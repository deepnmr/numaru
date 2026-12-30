#!/usr/bin/env node
// Which browser engines this machine and this numaru allow, and which browser the user really works in.
//   node doctor.mjs [--browser=<id>]
// Prints JSON with a state, the evidence and the one next step. Exit 0 when the attached engine is ready, else 2.
import { execFileSync, spawnSync } from "node:child_process";
import { accessSync, constants, existsSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { delimiter, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";

const WEEK = 7 * 24 * 3600 * 1000;

/** Browsers ego lite can import from, and ego lite itself. `bundle` is the macOS id, `windows` the ProgId start. */
export const CATALOG = [
	{ id: "ego", label: "ego lite", bundle: "com.citrolabs.ego.lite", process: /ego lite/i, data: { darwin: "Citro Labs/ego lite" } },
	{ id: "chrome", label: "Google Chrome", bundle: "com.google.chrome", process: /Google Chrome(?! Helper)|\/chrome$/i, desktop: "google-chrome", windows: "ChromeHTML", data: { darwin: "Google/Chrome", linux: "google-chrome", win32: "Google/Chrome/User Data" } },
	{ id: "edge", label: "Microsoft Edge", bundle: "com.microsoft.edgemac", process: /Microsoft Edge(?! Helper)|msedge/i, desktop: "microsoft-edge", windows: "MSEdgeHTM", data: { darwin: "Microsoft Edge", linux: "microsoft-edge", win32: "Microsoft/Edge/User Data" } },
	{ id: "brave", label: "Brave", bundle: "com.brave.browser", process: /Brave Browser(?! Helper)|\/brave$/i, desktop: "brave-browser", windows: "BraveHTML", data: { darwin: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", win32: "BraveSoftware/Brave-Browser/User Data" } },
	{ id: "arc", label: "Arc", bundle: "company.thebrowser.browser", process: /\/Arc$/, data: { darwin: "Arc/User Data" } },
	{ id: "dia", label: "Dia", bundle: "company.thebrowser.dia", process: /\/Dia$/, data: { darwin: "Dia/User Data" } },
	{ id: "vivaldi", label: "Vivaldi", bundle: "com.vivaldi.vivaldi", process: /Vivaldi(?! Helper)|\/vivaldi-bin$/i, desktop: "vivaldi", windows: "VivaldiHTM", data: { darwin: "Vivaldi", linux: "vivaldi", win32: "Vivaldi/User Data" } },
	{ id: "opera", label: "Opera", bundle: "com.operasoftware.opera", process: /\/Opera$|\/opera$/i, desktop: "opera", windows: "OperaStable", data: { darwin: "com.operasoftware.Opera", linux: "opera", win32: "Opera Software/Opera Stable" } },
	{ id: "comet", label: "Comet", bundle: "ai.perplexity.comet", process: /\/Comet$/, data: { darwin: "Comet" } },
	{ id: "yandex", label: "Yandex", bundle: "ru.yandex.desktop.yandex-browser", process: /Yandex(?! Helper)/, windows: "YandexHTML", data: { darwin: "Yandex/YandexBrowser", win32: "Yandex/YandexBrowser/User Data" } },
	{ id: "firefox", label: "Firefox", bundle: "org.mozilla.firefox", process: /firefox$/i, desktop: "firefox", windows: "FirefoxURL", data: { darwin: "Firefox", linux: ".mozilla/firefox", win32: "Mozilla/Firefox" }, gecko: true },
	{ id: "zen", label: "Zen", bundle: "app.zen-browser.zen", process: /\/zen$/i, data: { darwin: "zen" }, gecko: true },
	{ id: "safari", label: "Safari", bundle: "com.apple.safari", process: /Safari\.app\/Contents\/MacOS\/Safari$/, data: {}, unsupported: true },
];

const quiet = (command, args) => {
	try {
		return execFileSync(command, args, { encoding: "utf8", timeout: 10_000, stdio: ["ignore", "pipe", "ignore"] });
	} catch {
		return "";
	}
};
const answer = (command, args) => spawnSync(command, args, { encoding: "utf8", timeout: 10_000 });

function onPath(name) {
	for (const folder of (process.env.PATH ?? "").split(delimiter)) {
		if (!isAbsolute(folder)) continue;
		const file = join(folder, process.platform === "win32" ? `${name}.exe` : name);
		try {
			accessSync(file, constants.X_OK);
			if (statSync(file).isFile()) return file;
		} catch {
			/* next folder */
		}
	}
	return null;
}

function defaultBrowser(home) {
	if (process.platform === "darwin") {
		const plist = join(home, "Library/Preferences/com.apple.LaunchServices/com.apple.launchservices.secure.plist");
		const handlers = JSON.parse(quiet("plutil", ["-convert", "json", "-o", "-", plist]) || "{}").LSHandlers ?? [];
		const bundle = handlers.find((handler) => handler.LSHandlerURLScheme === "https")?.LSHandlerRoleAll?.toLowerCase();
		return bundle ? (CATALOG.find((entry) => entry.bundle === bundle)?.id ?? `other:${bundle}`) : null;
	}
	if (process.platform === "win32") {
		const answer = quiet("reg", ["query", "HKCU\\Software\\Microsoft\\Windows\\Shell\\Associations\\UrlAssociations\\https\\UserChoice", "/v", "ProgId"]);
		const progId = answer.match(/ProgId\s+REG_SZ\s+(\S+)/)?.[1];
		return progId ? (CATALOG.find((entry) => entry.windows && progId.startsWith(entry.windows))?.id ?? `other:${progId}`) : null;
	}
	const desktop = quiet("xdg-settings", ["get", "default-web-browser"]).trim();
	return desktop ? (CATALOG.find((entry) => entry.desktop && desktop.startsWith(entry.desktop))?.id ?? `other:${desktop}`) : null;
}

function dataRoot(entry, home) {
	const relative = entry.data[process.platform];
	if (!relative) return null;
	if (process.platform === "darwin") return join(home, "Library/Application Support", relative);
	if (process.platform === "win32") return join(process.env[entry.gecko ? "APPDATA" : "LOCALAPPDATA"] ?? join(home, "AppData", entry.gecko ? "Roaming" : "Local"), relative);
	return entry.gecko ? join(home, relative) : join(process.env.XDG_CONFIG_HOME ?? join(home, ".config"), relative);
}

function lastUse(root, gecko) {
	const files = gecko ? ["profiles.ini", "installs.ini"] : ["Local State", "Default/History", "Default/Preferences"];
	const times = files.map((file) => join(root, file)).filter((path) => existsSync(path)).map((path) => statSync(path).mtimeMs);
	return times.length ? Math.max(...times) : null;
}

export function signals({ home = homedir(), now = Date.now() } = {}) {
	const running = process.platform === "win32" ? quiet("tasklist", ["/fo", "csv", "/nh"]) : quiet("ps", ["-axo", "comm="]);
	const chosenByOs = defaultBrowser(home);
	const candidates = [];
	for (const entry of CATALOG) {
		const root = dataRoot(entry, home);
		const installed = root !== null && existsSync(root);
		const used = installed ? lastUse(root, entry.gecko) : null;
		const found = [];
		if (chosenByOs === entry.id) found.push("default");
		if (running.split("\n").some((line) => entry.process.test(line.trim().replace(/"/g, "")))) found.push("running");
		if (used !== null && now - used < WEEK) found.push("used-this-week");
		if (installed || found.length) candidates.push({ id: entry.id, label: entry.label, signals: found, importable: !entry.unsupported && entry.id !== "ego", ...(root && installed ? { userDataDir: root } : {}) });
	}
	return { defaultBrowser: chosenByOs, candidates };
}

/** The browser the user works in: what they said, else the default in use (or with nothing else in use), else the only one in use. */
export function decide({ defaultBrowser: chosenByOs, candidates }, told) {
	if (told) {
		const entry = candidates.find((item) => item.id === told) ?? CATALOG.find((item) => item.id === told);
		return entry ? { id: told, label: entry.label, confidence: "told", reason: "named by the user" } : { id: null, confidence: "none", reason: `unknown browser ${told}`, needsChoice: true };
	}
	const inUse = candidates.filter((item) => item.signals.some((signal) => signal !== "default"));
	const preferred = candidates.find((item) => item.id === chosenByOs);
	if (preferred && (preferred.signals.length > 1 || inUse.filter((item) => item.id !== preferred.id).length === 0))
		return { id: preferred.id, label: preferred.label, confidence: "high", reason: preferred.signals.length > 1 ? "the default browser, and in use" : "the default browser, nothing else in use" };
	if (!chosenByOs && inUse.length === 1) return { id: inUse[0].id, label: inUse[0].label, confidence: "medium", reason: "the only browser in use" };
	const why = chosenByOs?.startsWith("other:") ? `the default ${chosenByOs.slice(6)} is not a browser numaru knows` : !chosenByOs ? `${inUse.length} browsers in use and no default` : `the default ${chosenByOs} is idle while ${inUse.map((item) => item.id).join(", ")} ${inUse.length === 1 ? "is" : "are"} in use`;
	return { id: null, confidence: "none", reason: why, needsChoice: true };
}

function settingsEngine(home) {
	const file = join(process.env.NUMARU_HOME || join(home, ".numaru"), "agent", "layer-data", "numaru", "settings.json");
	try {
		return JSON.parse(readFileSync(file, "utf8")).browser?.engine ?? "auto";
	} catch {
		return "auto";
	}
}

async function ownedEngine() {
	const root = process.env.NUMARU_HOME || join(homedir(), ".numaru");
	const resolve = await import("../../../src/browser/resolve.ts");
	const owned = { library: false, browser: null, cloak: null };
	try {
		resolve.libraryPath(root);
		owned.library = true;
	} catch {
		/* reported as false */
	}
	try {
		owned.browser = resolve.executable(root, process.env.NUMARU_BROWSER ?? "");
	} catch {
		/* reported as null */
	}
	try {
		owned.cloak = (await import("./owned.mjs")).cloakPath();
	} catch {
		/* reported as null */
	}
	return owned;
}

async function main() {
	const home = homedir();
	const told = process.argv.find((arg) => arg.startsWith("--browser="))?.slice(10) || process.env.NUMARU_USER_BROWSER || undefined;
	const engine = settingsEngine(home);
	const ego = onPath("ego-browser");
	const said = ego ? answer(ego, ["--version"]) : null;
	const version = said?.status === 0 ? (`${said.stdout}\n${said.stderr}`.match(/ego-browser (\S+)/)?.[1] ?? null) : null;
	const found = signals({ home });
	const user = decide(found, told);
	const owned = await ownedEngine();
	const state = engine === "playwright" ? "attached-off" : !ego ? "no-ego" : !version ? "ego-broken" : "ready";
	const importStep = user.id && user.id !== "ego" && CATALOG.find((item) => item.id === user.id && !item.unsupported) ? `ego-browser import --browser ${user.id} --no-default` : null;
	const remedies = {
		ready: user.needsChoice
			? `Attached engine ready. Which browser holds the user's logins is unclear (${user.reason}): look in memory, else ask, before any import.`
			: importStep
				? `Attached engine ready. If a site is not signed in inside ego lite, the logins live in ${user.label}; ask the user before running: ${importStep}`
				: "Attached engine ready: the browser tool works in the user's ego lite.",
		"no-ego": "ego lite is not installed. Tell the user that this one step is theirs (see the ego-browser skill's install guide), wait, and run this doctor again. Do not start a headless browser instead.",
		"ego-broken": `ego-browser is on PATH but does not answer. ${process.platform === "darwin" ? 'Run: open -g -a "ego lite"' : "Open ego lite yourself (start its application)"}; wait a few seconds and run this doctor again. Only if it is still ego-broken, ask the user to open ego lite and look at what it shows.`,
		"attached-off": "browser.engine is playwright: the browser tool runs numaru's own empty profile and nobody's logins. Say that a signed-in task needs browser.engine auto or ego, and stop.",
	};
	const report = {
		state,
		setting: engine,
		ego: { path: ego, version },
		owned,
		userBrowser: user,
		defaultBrowser: found.defaultBrowser,
		candidates: found.candidates,
		remedy: remedies[state],
	};
	console.log(JSON.stringify(report, null, 2));
	process.exitCode = state === "ready" ? 0 : 2;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
