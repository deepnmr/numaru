// A browser of your own, for a script you write and run with node: an empty profile that is removed afterwards (or a
// pinned CloakBrowser profile), dialogs answered before the page waits on them, the network read as data, flight traces,
// overlays named, device emulation, coordinates and a hand-over to a person. Built on numaru's playwright-core.
//   import { launch, snapshot } from "<this skill>/scripts/owned.mjs";
//   const owned = await launch(); try { await owned.page.goto(url); console.log(await snapshot(owned.page)); } finally { await owned.close(); }
import { randomInt } from "node:crypto";
import { chmodSync, closeSync, existsSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { executable, libraryPath } from "../../../src/browser/resolve.ts";

const home = () => process.env.NUMARU_HOME || join(homedir(), ".numaru");
const LOG_TAIL = 16_384;

/** Screen sizes that are set together: size, density, touch, user agent. `null` in emulate() undoes them. */
export const DEVICES = Object.freeze({
	"iphone-14": { width: 390, height: 844, scale: 3, mobile: true, touch: true, platform: "iPhone", agent: "Mozilla/5.0 (iPhone; CPU iPhone OS 16_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.1 Mobile/15E148 Safari/604.1" },
	"pixel-7": { width: 412, height: 915, scale: 2.625, mobile: true, touch: true, platform: "Linux armv8l", agent: "Mozilla/5.0 (Linux; Android 13; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/118.0.0.0 Mobile Safari/537.36" },
	"ipad-air": { width: 820, height: 1180, scale: 2, mobile: true, touch: true, platform: "MacIntel", agent: "Mozilla/5.0 (iPad; CPU OS 16_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.1 Mobile/15E148 Safari/604.1" },
	"desktop-1440": { width: 1440, height: 900, scale: 1, mobile: false, touch: false },
});

const SEED_FILE = ".numaru-cloak.json";
const [LOWEST_SEED, HIGHEST_SEED] = [10_000, 99_999];

function seedOf(value) {
	const seed = typeof value === "string" && value.trim() !== "" ? Number(value) : value;
	if (!Number.isInteger(seed) || seed < LOWEST_SEED || seed > HIGHEST_SEED) throw new RangeError(`the fingerprint seed is a whole number from ${LOWEST_SEED} to ${HIGHEST_SEED}`);
	return seed;
}

/** The newest CloakBrowser under ~/.cloakbrowser, or CLOAKBROWSER_BIN. */
export function cloakPath(root = join(homedir(), ".cloakbrowser")) {
	if (process.env.CLOAKBROWSER_BIN) return process.env.CLOAKBROWSER_BIN;
	const inside = process.platform === "darwin" ? ["Chromium.app", "Contents", "MacOS", "Chromium"] : process.platform === "win32" ? ["chrome.exe"] : ["chrome"];
	const found = existsSync(root)
		? readdirSync(root)
				.filter((name) => name.startsWith("chromium-"))
				.sort()
				.map((name) => join(root, name, ...inside))
				.filter((path) => existsSync(path))
		: [];
	if (found.length === 0) throw new Error(`no CloakBrowser under ${root}; install it or set CLOAKBROWSER_BIN`);
	return found.at(-1);
}

/** Pins a seed to the profile on first use and refuses another one later, so a site sees the same browser every time. */
export function cloakProfile({ profileDir = process.env.CLOAK_PROFILE_DIR || join(home(), "browser", "cloak"), seed = process.env.CLOAK_FINGERPRINT_SEED, args = [] } = {}) {
	const folder = resolve(profileDir);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	chmodSync(folder, 0o700);
	const file = join(folder, SEED_FILE);
	const asked = seed === undefined || seed === "" ? null : seedOf(seed);
	const read = () => {
		try {
			return seedOf(JSON.parse(readFileSync(file, "utf8")).seed);
		} catch (error) {
			if (error.code === "ENOENT") return null;
			throw new Error(`${file} is not a seed record: ${error.message}`, { cause: error });
		}
	};
	let pinned = read();
	if (pinned === null) {
		const chosen = asked ?? randomInt(LOWEST_SEED, HIGHEST_SEED + 1);
		try {
			const handle = openSync(file, "wx", 0o600);
			writeFileSync(handle, `${JSON.stringify({ seed: chosen })}\n`);
			closeSync(handle);
			pinned = chosen;
		} catch (error) {
			if (error.code !== "EEXIST") throw error;
			pinned = read();
		}
	}
	if (asked !== null && asked !== pinned) throw new Error(`this profile keeps seed ${pinned}; ${asked} was asked for`);
	const fixed = args.filter((arg) => /^--(user-data-dir|fingerprint|fingerprint-platform)(=|$)/.test(arg));
	if (fixed.length > 0) throw new Error(`these would change the pinned identity: ${fixed.join(" ")}`);
	const platform = process.platform === "darwin" ? "macos" : process.platform === "win32" ? "windows" : "linux";
	return { profileDir: folder, seed: pinned, args: ["--no-first-run", "--no-default-browser-check", "--disable-session-crashed-bubble", `--fingerprint=${pinned}`, `--fingerprint-platform=${platform}`, ...args] };
}

async function library() {
	const loaded = await import(pathToFileURL(libraryPath(home())).href);
	return loaded.chromium ? loaded : loaded.default;
}

function answerDialogs(page, policy) {
	page.on("dialog", async (dialog) => {
		const answer = typeof policy === "function" ? await policy({ type: dialog.type(), message: dialog.message() }) : policy;
		await (answer?.accept === false ? dialog.dismiss() : dialog.accept(answer?.promptText)).catch(() => undefined);
	});
}

/**
 * Starts a browser with a profile of its own. Without `profile` a fresh folder is made and removed by close().
 * `cloak: { profileDir, seed }` starts CloakBrowser on its pinned profile instead; that profile is kept.
 * `dialog`: `{ accept, promptText }` or a function of `{ type, message }`; alert, confirm, prompt and beforeunload never wait.
 */
export async function launch({ headless = true, profile, keepProfile = false, executablePath, args = [], device, viewport, dialog = { accept: true }, cloak } = {}) {
	const { chromium } = await library();
	let folder = profile;
	let extra = args;
	let path = executablePath;
	if (cloak) {
		const pinned = cloakProfile({ ...cloak, args });
		[folder, extra, path, keepProfile] = [pinned.profileDir, pinned.args, path ?? cloakPath(), true];
	}
	const owned = folder === undefined;
	folder = owned ? mkdtempSync(join(tmpdir(), "numaru-owned-")) : resolve(folder);
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const log = join(folder, "numaru-browser.log");
	const preset = typeof device === "string" ? DEVICES[device] : device;
	if (device !== undefined && !preset) throw new Error(`unknown device ${device}; known: ${Object.keys(DEVICES).join(", ")}`);
	let context;
	try {
		context = await chromium.launchPersistentContext(folder, {
			executablePath: path ?? executable(home(), process.env.NUMARU_BROWSER ?? ""),
			headless,
			args: ["--enable-logging", `--log-file=${log}`, ...extra],
			viewport: preset ? { width: preset.width, height: preset.height } : (viewport ?? { width: 1280, height: 800 }),
			...(preset ? { deviceScaleFactor: preset.scale, isMobile: preset.mobile, hasTouch: preset.touch, ...(preset.agent ? { userAgent: preset.agent } : {}) } : {}),
		});
	} catch (error) {
		if (owned && !keepProfile) rmSync(folder, { recursive: true, force: true });
		throw error;
	}
	for (const page of context.pages()) answerDialogs(page, dialog);
	context.on("page", (page) => answerDialogs(page, dialog));
	const page = context.pages()[0] ?? (await context.newPage());
	const tail = () => {
		try {
			const text = readFileSync(log, "utf8");
			return text.slice(-LOG_TAIL);
		} catch {
			return "";
		}
	};
	let closed = false;
	return {
		context,
		page,
		profile: folder,
		/** The end of the browser's own log: where a failure outside the page shows. */
		log: tail,
		async close() {
			if (closed) return tail();
			closed = true;
			await context.close().catch(() => undefined);
			const last = tail();
			// A profile left behind is a signed-in browser nobody watches.
			if (owned && !keepProfile) rmSync(folder, { recursive: true, force: true });
			return last;
		},
	};
}

/** The accessibility tree with refs (`e3`, and `f1e3` inside frames). Use the refs at once: the next snapshot replaces them. */
export function snapshot(page, { boxes = false, depth } = {}) {
	return page.ariaSnapshot({ mode: "ai", boxes, ...(depth === undefined ? {} : { depth }) });
}

/** The element behind a ref of the latest snapshot, also inside frames. */
export const byRef = (page, ref) => page.getByRef(ref);

/** What covers the viewport: samples a grid, lifts each hit to a large positioned ancestor, and names the one that blocks. */
export function layers(page, { grid = 5 } = {}) {
	return page.evaluate((size) => {
		const width = Math.round(visualViewport?.width ?? innerWidth);
		const height = Math.round(visualViewport?.height ?? innerHeight);
		const counts = new Map();
		const topAt = (x, y) => {
			let node = document.elementsFromPoint(x, y)[0] ?? null;
			for (const seen = new Set(); node?.shadowRoot && !seen.has(node); ) {
				seen.add(node);
				const inner = node.shadowRoot.elementsFromPoint(x, y).find((item) => item !== node);
				if (!inner) break;
				node = inner;
			}
			return node;
		};
		const up = (node) => node.parentElement ?? node.getRootNode?.().host ?? null;
		const lift = (start) => {
			for (let node = start; node && node.nodeType === 1; node = up(node)) {
				const place = getComputedStyle(node).position;
				const box = node.getBoundingClientRect();
				if (["fixed", "sticky", "absolute"].includes(place) && box.width * box.height >= 0.5 * width * height) return node;
			}
			return start;
		};
		const nameOf = (node) => {
			const label = node.getAttribute("aria-label");
			if (label) return label;
			const by = (node.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean).map((id) => document.getElementById(id)?.textContent?.trim() ?? "").filter(Boolean).join(" ");
			if (by) return by;
			const heading = node.querySelector("h1,h2,h3,h4,h5,h6")?.textContent?.trim();
			return heading || (node.innerText || node.textContent || "").trim().replace(/\s+/g, " ").slice(0, 80);
		};
		for (let row = 0; row < size; row++)
			for (let column = 0; column < size; column++) {
				const hit = topAt(width * 0.05 + ((column + 0.5) * width * 0.9) / size, height * 0.05 + ((row + 0.5) * height * 0.9) / size);
				if (hit) counts.set(lift(hit), (counts.get(lift(hit)) ?? 0) + 1);
			}
		const found = [...counts].map(([node, count]) => ({
			node,
			info: {
				tagName: node.tagName,
				role: node.getAttribute("role") ?? "",
				name: nameOf(node),
				coverage: count / (size * size),
				position: getComputedStyle(node).position,
				selectorHint: node.id ? `#${node.id}` : [node.tagName.toLowerCase(), ...node.classList].join("."),
				ariaModal: node.getAttribute("aria-modal") === "true",
			},
		}));
		found.sort((a, b) => b.info.coverage - a.info.coverage);
		const main = (node) => node === document.documentElement || node === document.body || node.tagName === "MAIN" || node.getAttribute("role")?.toLowerCase() === "main";
		const blocks = ({ node, info }) => {
			if (info.coverage < 0.6 || getComputedStyle(node).pointerEvents === "none") return false;
			if (["dialog", "alertdialog"].includes(info.role.toLowerCase()) || info.ariaModal) return true;
			return !main(node) && (info.position === "fixed" || info.position === "absolute");
		};
		return { blocking: found.find(blocks)?.info ?? null, candidates: found.map(({ info }) => info), viewport: { width, height } };
	}, grid);
}

/** One line for the top of a snapshot: the overlay that swallows clicks, or none. */
export function layersLine(result) {
	const block = result?.blocking;
	return block ? `@layers blocking=${block.role || block.tagName} "${block.name}" coverage=${Math.round(block.coverage * 100)}% hint=${block.selectorHint}` : "@layers none";
}

export async function snapshotWithLayers(page, options) {
	const found = await layers(page);
	return `${layersLine(found)}\n${await snapshot(page, options)}`;
}

const JSON_TYPE = /^application\/json\s*(;|$)|\+json\s*(;|$)/i;
const fits = (value, pattern) => pattern === undefined || (value != null && (pattern instanceof RegExp ? pattern.test(String(value)) : String(value).includes(String(pattern))));
const same = (value, wanted) => wanted === undefined || String(value ?? "").toLowerCase() === String(wanted).toLowerCase();
const matcher = (match) => (typeof match === "function" ? match : (entry) => fits(entry.url, match?.url) && same(entry.method, match?.method) && fits(entry.mimeType, match?.mimeType) && same(entry.resourceType, match?.resourceType));

/** Records every response of the page with its body (up to maxBodyBytes) until dispose(). Start it before the action. */
export function snoop(page, { match, bodies = true, maxEntries = 500, maxBodyBytes = 5_000_000 } = {}) {
	const wanted = matcher(match);
	const buffer = [];
	const seen = [];
	const waiters = new Set();
	let pending = Promise.resolve();
	const keep = (entry) => {
		buffer.push(entry);
		seen.push(entry);
		while (buffer.length > maxEntries) buffer.shift();
		while (seen.length > maxEntries) seen.shift();
		for (const waiter of [...waiters]) if (waiter.test(entry)) waiter.done(entry);
	};
	const record = (request, response, failure) => {
		const entry = {
			url: request.url(),
			method: request.method(),
			resourceType: request.resourceType(),
			requestHeaders: request.headers(),
			postData: request.postData() ?? null,
			status: response?.status() ?? null,
			statusText: response?.statusText() ?? null,
			mimeType: (response?.headers()["content-type"] ?? "").split(";")[0] || null,
			responseHeaders: response?.headers() ?? null,
			startedAt: Math.round(request.timing().startTime) || Date.now(),
			finishedAt: Date.now(),
			failed: Boolean(failure),
			errorText: failure ?? null,
			body: null,
			size: 0,
			bodySkipped: false,
		};
		return entry;
	};
	const onDone = (request) => {
		pending = pending.then(async () => {
			const response = await request.response().catch(() => null);
			const entry = record(request, response, null);
			if (!wanted(entry)) return;
			if (bodies && response) {
				const bytes = await response.body().catch(() => null);
				if (bytes) {
					entry.size = bytes.length;
					if (bytes.length > maxBodyBytes) entry.bodySkipped = true;
					else entry.body = bytes.toString("utf8");
				}
			}
			keep(entry);
		});
	};
	const onFail = (request) => {
		pending = pending.then(() => {
			const entry = record(request, null, request.failure()?.errorText ?? "failed");
			if (wanted(entry)) keep(entry);
		});
	};
	page.on("requestfinished", onDone);
	page.on("requestfailed", onFail);
	const pop = () => buffer.splice(0, buffer.length);
	return {
		entries: () => [...buffer],
		pop,
		/** Every buffered JSON body, parsed, and the buffer emptied. */
		popJson() {
			const values = [];
			for (const entry of pop())
				if (JSON_TYPE.test(entry.mimeType ?? "") && entry.body !== null)
					try {
						values.push(JSON.parse(entry.body));
					} catch {
						/* not JSON after all */
					}
			return values;
		},
		/** Waits for a matching response, also one already buffered. Bounded: rejects after timeoutMs. */
		waitFor(match, { timeoutMs = 30_000 } = {}) {
			const test = matcher(match);
			const ready = buffer.find(test);
			if (ready) return Promise.resolve(ready);
			return new Promise((done, fail) => {
				const waiter = { test, done: (entry) => (clearTimeout(timer), waiters.delete(waiter), done(entry)) };
				const timer = setTimeout(() => (waiters.delete(waiter), fail(new Error(`no response matched within ${timeoutMs} ms`))), timeoutMs);
				waiters.add(waiter);
			});
		},
		/** One line per request seen, also those already taken: method, status, type, size, address. */
		summary({ max = 50 } = {}) {
			return seen
				.slice(-max)
				.map((entry) => `${entry.method} ${entry.status ?? (entry.failed ? "FAIL" : "-")} ${entry.mimeType ?? "-"} ${entry.size} ${entry.url}`)
				.join("\n");
		},
		settled: () => pending,
		dispose() {
			page.off("requestfinished", onDone);
			page.off("requestfailed", onFail);
			for (const waiter of waiters) waiters.delete(waiter);
		},
	};
}

/** Scrolls, takes what new JSON arrived, and stops at minItems or maxScrolls, whichever comes first. */
export async function* collectWhileScrolling(page, watcher, { minItems = 100, maxScrolls = 10, settleMs = 1200, extract = (json) => (Array.isArray(json) ? json : (json?.items ?? [])) } = {}) {
	let total = 0;
	const take = async () => {
		await watcher.settled();
		const batch = watcher.popJson().flatMap((json) => extract(json) ?? []);
		total += batch.length;
		return batch;
	};
	const first = await take();
	if (first.length) yield first;
	for (let scroll = 0; scroll < maxScrolls && total < minItems; scroll++) {
		await page.mouse.wheel(0, (page.viewportSize()?.height ?? 800) * 0.9);
		await page.waitForLoadState("networkidle", { timeout: settleMs }).catch(() => undefined);
		const batch = await take();
		if (batch.length) yield batch;
	}
}

/** A HAR 1.2 log of snoop entries. */
export function toHar(entries, { creator = { name: "numaru", version: "1" } } = {}) {
	const pairs = (headers) => Object.entries(headers ?? {}).map(([name, value]) => ({ name, value: String(value) }));
	return {
		log: {
			version: "1.2",
			creator,
			pages: [],
			entries: entries.map((entry) => {
				const time = Math.max(0, (entry.finishedAt ?? entry.startedAt ?? 0) - (entry.startedAt ?? 0));
				const url = new URL(entry.url);
				return {
					startedDateTime: new Date(entry.startedAt ?? 0).toISOString(),
					time,
					request: {
						method: entry.method,
						url: entry.url,
						httpVersion: "HTTP/1.1",
						headers: pairs(entry.requestHeaders),
						queryString: [...url.searchParams].map(([name, value]) => ({ name, value })),
						cookies: [],
						headersSize: -1,
						bodySize: entry.postData ? Buffer.byteLength(entry.postData) : 0,
						...(entry.postData ? { postData: { mimeType: entry.requestHeaders?.["content-type"] ?? "", text: entry.postData } } : {}),
					},
					response: {
						status: entry.status ?? 0,
						statusText: entry.statusText ?? "",
						httpVersion: "HTTP/1.1",
						headers: pairs(entry.responseHeaders),
						cookies: [],
						content: { size: entry.size ?? 0, mimeType: entry.mimeType ?? "", ...(entry.body !== null && entry.body !== undefined ? { text: entry.body } : {}) },
						redirectURL: "",
						headersSize: -1,
						bodySize: entry.size ?? 0,
					},
					cache: {},
					timings: { send: 0, wait: time, receive: 0 },
					...(entry.failed ? { _errorText: entry.errorText ?? "" } : {}),
				};
			}),
		},
	};
}

/** QA evidence: each step with a picture before and after, the console and the network, as trace.jsonl and trace.har. */
export function trace(page, { dir, screenshots = true, maxBodyBytes = 1_000_000 } = {}) {
	if (typeof dir !== "string" || dir === "") throw new TypeError("trace needs a dir");
	const shots = join(dir, "screenshots");
	mkdirSync(shots, { recursive: true });
	const watcher = snoop(page, { maxBodyBytes, maxEntries: 5000 });
	const records = [];
	const network = [];
	let sequence = 0;
	const note = (event) => {
		const entry = { ...event, at: Date.now(), seq: sequence++ };
		records.push(entry);
		return entry;
	};
	const onConsole = (message) => note({ kind: "console", type: message.type(), text: message.text().slice(0, 2000) });
	const onError = (error) => note({ kind: "pageerror", text: String(error.message ?? error).slice(0, 2000) });
	const onNavigate = (frame) => frame === page.mainFrame() && note({ kind: "navigation", url: frame.url() });
	const onDialog = (dialog) => note({ kind: "dialog", type: dialog.type(), message: dialog.message() });
	page.on("console", onConsole);
	page.on("pageerror", onError);
	page.on("framenavigated", onNavigate);
	page.on("dialog", onDialog);
	const slug = (text) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "step";
	const shoot = async (step, phase) => {
		const file = join(shots, `${step.seq}-${slug(step.name)}-${phase}.png`);
		try {
			await page.screenshot({ path: file });
			step.screenshots[phase] = file;
		} catch (error) {
			note({ kind: "warning", scope: `screenshot ${phase}`, text: error.message });
		}
	};
	const drain = async () => {
		await watcher.settled();
		for (const entry of watcher.pop()) {
			network.push(entry);
			note({ kind: "network", method: entry.method, status: entry.status, url: entry.url, size: entry.size, failed: entry.failed });
		}
	};
	let stopped;
	return {
		async step(name, work) {
			const step = note({ kind: "step", name: String(name), startedAt: Date.now(), screenshots: {} });
			if (screenshots) await shoot(step, "before");
			try {
				return await work();
			} catch (error) {
				step.error = error.message;
				throw error;
			} finally {
				step.endedAt = Date.now();
				if (screenshots) await shoot(step, "after");
				await drain();
			}
		},
		mark: (name, data) => note({ kind: "mark", name: String(name), data: data ?? null }),
		/** Writes the files; call it in finally. */
		async stop() {
			if (stopped) return stopped;
			await drain();
			watcher.dispose();
			page.off("console", onConsole);
			page.off("pageerror", onError);
			page.off("framenavigated", onNavigate);
			page.off("dialog", onDialog);
			writeFileSync(join(dir, "trace.jsonl"), records.map((entry) => JSON.stringify(entry)).join("\n") + "\n");
			writeFileSync(join(dir, "trace.har"), JSON.stringify(toHar(network), null, 1));
			const steps = records.filter((entry) => entry.kind === "step");
			stopped = { dir, steps: steps.length, failed: steps.filter((entry) => entry.error).length, network: network.length, files: ["trace.jsonl", "trace.har"] };
			return stopped;
		},
	};
}

/** Stubs, fails or blocks requests. Interception slows every request: dispose() as soon as it is not needed. */
export function routes(page) {
	const added = [];
	return {
		async add(match, handler) {
			const test = typeof match === "function" ? (request) => match(request) : match;
			const wrapped = typeof match === "function" ? async (route, request) => ((await test(request)) ? handler(route, request) : route.fallback()) : handler;
			await page.route(typeof match === "function" ? "**/*" : test, wrapped);
			added.push([typeof match === "function" ? "**/*" : test, wrapped]);
		},
		async dispose() {
			for (const [pattern, handler] of added.splice(0)) await page.unroute(pattern, handler);
		},
	};
}

/** Drops expired cookies and duplicates, keeps __Host- cookies secure and on the root, __Secure- cookies secure. */
export function sanitizeCookies(cookies, now = Date.now() / 1000) {
	const kept = new Map();
	for (const cookie of cookies) {
		if (cookie.expires && cookie.expires > 0 && cookie.expires < now) continue;
		const domain = String(cookie.domain ?? "").replace(/^\./, "");
		const clean = { name: cookie.name, value: cookie.value, path: cookie.path || "/", secure: Boolean(cookie.secure), httpOnly: Boolean(cookie.httpOnly) };
		if (cookie.name.startsWith("__Host-")) Object.assign(clean, { secure: true, path: "/", url: `https://${domain}/` });
		else clean.domain = cookie.domain;
		if (cookie.name.startsWith("__Secure-")) clean.secure = true;
		if (cookie.expires && cookie.expires > 0) clean.expires = cookie.expires;
		if (cookie.sameSite && (cookie.sameSite !== "None" || clean.secure)) clean.sameSite = cookie.sameSite;
		const key = `${clean.name}|${clean.domain ?? clean.url}|${clean.path}`;
		if ((kept.get(key)?.expires ?? 0) <= (clean.expires ?? 0) || !kept.has(key)) kept.set(key, clean);
	}
	return [...kept.values()];
}

/** Puts an exported cookie set into this owned profile. They count from the next navigation: reload afterwards. */
export async function injectCookies(context, cookies) {
	const clean = sanitizeCookies(cookies).map(({ url, ...rest }) => (url ? { ...rest, url } : rest));
	await context.addCookies(clean);
	return clean.length;
}

const sessions = new WeakMap();
const cdp = async (page) => {
	if (!sessions.has(page)) sessions.set(page, await page.context().newCDPSession(page));
	return sessions.get(page);
};

/** Sets size, density, touch and user agent together; a bare viewport change would be a desktop page at phone size. */
export async function emulate(page, name) {
	const session = await cdp(page);
	if (name === null) {
		await session.send("Emulation.clearDeviceMetricsOverride");
		await session.send("Emulation.setTouchEmulationEnabled", { enabled: false });
		const original = page.__numaruAgent;
		if (original) await session.send("Emulation.setUserAgentOverride", { userAgent: original });
		return null;
	}
	const preset = typeof name === "string" ? DEVICES[name] : name;
	if (!preset) throw new Error(`unknown device ${name}; known: ${Object.keys(DEVICES).join(", ")}`);
	page.__numaruAgent ??= await page.evaluate(() => navigator.userAgent);
	await session.send("Emulation.setDeviceMetricsOverride", { width: preset.width, height: preset.height, deviceScaleFactor: preset.scale, mobile: preset.mobile, screenWidth: preset.width, screenHeight: preset.height });
	await session.send("Emulation.setTouchEmulationEnabled", { enabled: preset.touch, maxTouchPoints: preset.touch ? 5 : 1 });
	if (preset.agent) await session.send("Emulation.setUserAgentOverride", { userAgent: preset.agent, platform: preset.platform });
	return preset;
}

/** The size the page itself sees now. Read it after emulate() and before trusting any coordinate. */
export const viewport = (page) => page.evaluate(() => ({ width: innerWidth, height: innerHeight, scale: devicePixelRatio }));

/** Pixel work in viewport coordinates: a picture to read positions from, clicks, drags with intermediate steps, a cut-out to read text from. */
export function pointer(page, { settleMs = 600 } = {}) {
	const point = (value, name) => {
		if (!Number.isFinite(value?.x) || !Number.isFinite(value?.y)) throw new RangeError(`${name} needs finite x and y`);
	};
	const settle = async () => {
		await page.waitForTimeout(settleMs);
		return snapshot(page);
	};
	return {
		screenshot: (path) => page.screenshot({ path }),
		async click(bounds, { approachSteps } = {}) {
			point(bounds, "bounds");
			const center = { x: bounds.x + (bounds.width ?? 0) / 2, y: bounds.y + (bounds.height ?? 0) / 2 };
			if (approachSteps) await page.mouse.move(center.x, center.y, { steps: approachSteps });
			await page.mouse.click(center.x, center.y);
			return settle();
		},
		async drag(from, to, { steps = 25 } = {}) {
			point(from, "from");
			point(to, "to");
			if (!Number.isInteger(steps) || steps < 1) throw new RangeError("steps is a whole number of 1 or more");
			await page.mouse.move(from.x, from.y);
			await page.mouse.down();
			try {
				await page.mouse.move(to.x, to.y, { steps });
			} finally {
				await page.mouse.up();
			}
			return settle();
		},
		/** A picture of one region; open it with read and read the text yourself. */
		region: (bounds, path) => page.screenshot({ path, clip: bounds }),
	};
}

/**
 * Brings the window to the front with a bar and a Done button, then waits for `until` ({ url }, { selector } or a function
 * of the page), Done, or timeoutMs. Needs `headless: false`. Outcome: continued, cancelled or timed_out. Respect it.
 */
export async function requestHuman(page, { prompt, until, timeoutMs = 300_000, pollMs = 500, signal } = {}) {
	const started = Date.now();
	const end = (outcome, reason) => ({ outcome, reason, elapsedMs: Date.now() - started });
	const bar = (text) => {
		if (document.querySelector("[data-numaru-human]")) return;
		const host = document.createElement("div");
		host.dataset.numaruHuman = "1";
		host.style.cssText = "position:fixed;inset:0 0 auto 0;z-index:2147483647";
		const root = host.attachShadow({ mode: "open" });
		const line = document.createElement("div");
		line.style.cssText = "display:flex;gap:12px;align-items:center;padding:10px 16px;background:#111;color:#fff;font:14px/1.4 system-ui,sans-serif";
		const words = document.createElement("span");
		words.textContent = text;
		const done = document.createElement("button");
		done.textContent = "Done";
		done.onclick = () => (window.__numaruHumanDone = true);
		line.append(words, done);
		root.append(line);
		document.documentElement.append(host);
	};
	const met = async () => {
		if (typeof until === "function") return Boolean(await until(page));
		if (until?.url !== undefined) return until.url instanceof RegExp ? until.url.test(page.url()) : page.url().includes(String(until.url));
		if (typeof until?.selector === "string") return page.evaluate((selector) => document.querySelector(selector) !== null, until.selector).catch(() => false);
		return false;
	};
	try {
		await page.bringToFront().catch(() => undefined);
		for (;;) {
			if (signal?.aborted) return end("cancelled", "signal");
			if (Date.now() - started >= timeoutMs) return end("timed_out", "timed_out");
			if (await met()) return end("continued", "until");
			if (await page.evaluate(() => window.__numaruHumanDone === true).catch(() => false)) return end("continued", "done-button");
			await page.evaluate(bar, String(prompt ?? "")).catch(() => undefined);
			await new Promise((done) => setTimeout(done, Math.min(pollMs, Math.max(0, timeoutMs - (Date.now() - started)))));
		}
	} finally {
		await page
			.evaluate(() => {
				for (const node of document.querySelectorAll("[data-numaru-human]")) node.remove();
				delete window.__numaruHumanDone;
			})
			.catch(() => undefined);
	}
}

/** Size of a text for a model, to decide whether to send it whole. */
export const tokens = (text) => ({ bytes: Buffer.byteLength(text), estTokens: Math.ceil(Buffer.byteLength(text) / 4) });
