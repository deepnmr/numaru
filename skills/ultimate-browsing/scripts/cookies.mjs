#!/usr/bin/env node
// Reads the cookies of chosen domains from a browser on this machine (Chromium family or Firefox), decrypted with the key
// the operating system keeps for it, and writes them to a file of the owner only or into a running browser over CDP.
//   node cookies.mjs --browser chrome|brave|chromium|firefox --domain <domain>... [--output <file>] [--inject [--cdp 9242]]
// It always reads the default profile. Run it only where that is not the profile a person uses, for example an account made
// for automation; a login the user holds is used in their own browser instead (SKILL.md, tier 2b).
import { execFileSync } from "node:child_process";
import { createCipheriv, createDecipheriv, createHash, pbkdf2Sync } from "node:crypto";
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, renameSync, rmSync, writeSync, closeSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

export const BROWSERS = {
	chrome: { kind: "chromium", storage: "Chrome Safe Storage", secretApp: "chrome", dirs: { darwin: "Google/Chrome", linux: "google-chrome", win32: "Google/Chrome/User Data" } },
	brave: { kind: "chromium", storage: "Brave Safe Storage", secretApp: "brave", dirs: { darwin: "BraveSoftware/Brave-Browser", linux: "BraveSoftware/Brave-Browser", win32: "BraveSoftware/Brave-Browser/User Data" } },
	chromium: { kind: "chromium", storage: "Chromium Safe Storage", secretApp: "chromium", dirs: { darwin: "Chromium", linux: "chromium", win32: "Chromium/User Data" } },
	firefox: { kind: "firefox", storage: null, dirs: { darwin: "Firefox/Profiles", linux: ".mozilla/firefox", win32: "Mozilla/Firefox/Profiles" } },
};
const PROFILES = ["Default", "Profile 1", "Profile 2"];
const SAME_SITE = { "-1": "None", 0: "None", 1: "Lax", 2: "Strict" };
/** When some of these are present only they are injected: the session cookies of the large sign-in services. */
export const IMPORTANT = new Set(["SID", "SSID", "HSID", "APISID", "SAPISID", "__Secure-1PSID", "__Secure-3PSID", "__Secure-1PSIDTS", "__Secure-3PSIDTS", "LOGIN_INFO", "PREF", "VISITOR_INFO1_LIVE", "YSC", "NID", "CONSENT"]);

export function platformBase(platform, kind, home = homedir(), env = process.env) {
	if (platform === "darwin") return join(home, "Library", "Application Support");
	if (platform === "linux") return kind === "firefox" ? home : (env.XDG_CONFIG_HOME ?? join(home, ".config"));
	if (platform === "win32") return env.LOCALAPPDATA ?? join(home, "AppData", "Local");
	throw new Error(`unsupported platform: ${platform}`);
}

export function cookieDb(browser, platform, base) {
	const spec = BROWSERS[browser];
	if (!spec) throw new Error(`unsupported browser: ${browser}`);
	const dirsOf = spec.dirs[platform];
	if (!dirsOf) throw new Error(`${browser} is not known on ${platform}`);
	const root = join(base ?? platformBase(platform, spec.kind), dirsOf);
	if (spec.kind === "firefox") {
		if (!existsSync(root)) throw new Error(`no Firefox profiles at ${root}`);
		const found = readdirSync(root).sort().map((name) => join(root, name, "cookies.sqlite")).find((path) => existsSync(path));
		if (!found) throw new Error(`no cookies.sqlite under ${root}`);
		return found;
	}
	for (const profile of PROFILES) for (const path of [join(root, profile, "Cookies"), join(root, profile, "Network", "Cookies")]) if (existsSync(path)) return path;
	throw new Error(`no Cookies database under ${root}`);
}

const likeEscape = (value) => value.replaceAll("\\", "\\\\").replaceAll("%", "\\%").replaceAll("_", "\\_");
/** The domain itself, its dotted form, and every subdomain; `_` and `%` in a domain are literal, not wildcards. */
export function domainWhere(column, domains) {
	const clean = [...new Set(domains.map((domain) => domain.trim().toLowerCase().replace(/^\.+/, "")))].filter(Boolean).sort();
	if (clean.length === 0) throw new Error("at least one cookie domain is needed");
	return { sql: clean.map(() => `(${column} = ? OR ${column} = ? OR ${column} LIKE ? ESCAPE '\\')`).join(" OR "), params: clean.flatMap((domain) => [domain, `.${domain}`, `%.${likeEscape(domain)}`]) };
}

/** Chromium's os_crypt key: PBKDF2-SHA1 over "saltysalt", 1003 rounds on macOS and 1 on Linux, 16 bytes; on Windows the 32-byte key itself. */
export function deriveKey(platform, secret) {
	if (platform === "win32") {
		if (secret.length !== 32) throw new Error(`the Windows key must be 32 bytes, not ${secret.length}`);
		return secret;
	}
	if (platform === "darwin" || platform === "linux") return pbkdf2Sync(secret, "saltysalt", platform === "darwin" ? 1003 : 1, 16, "sha1");
	throw new Error(`unsupported platform: ${platform}`);
}

/** v10/v11 values: AES-128-CBC with an IV of 16 spaces (macOS, Linux) or AES-256-GCM (Windows). From database version 24 on, the plain text starts with the SHA-256 of the host. */
export function decrypt(platform, key, encrypted, { hostPrefixed = false } = {}) {
	const bytes = Buffer.from(encrypted ?? []);
	if (bytes.length === 0) return "";
	const prefix = bytes.subarray(0, 3).toString("latin1");
	if (prefix !== "v10" && prefix !== "v11") return bytes.toString("utf8");
	let plain;
	if (platform === "win32") {
		const decipher = createDecipheriv("aes-256-gcm", key, bytes.subarray(3, 15));
		decipher.setAuthTag(bytes.subarray(bytes.length - 16));
		plain = Buffer.concat([decipher.update(bytes.subarray(15, bytes.length - 16)), decipher.final()]);
	} else {
		const decipher = createDecipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20)).setAutoPadding(false);
		plain = Buffer.concat([decipher.update(bytes.subarray(3)), decipher.final()]);
		const pad = plain.at(-1) ?? 0;
		if (pad >= 1 && pad <= 16) plain = plain.subarray(0, plain.length - pad);
	}
	return (hostPrefixed && plain.length >= 32 ? plain.subarray(32) : plain).toString("utf8");
}

/** The reverse of decrypt on macOS and Linux, for tests and fixtures. */
export function encrypt(key, value, host) {
	const cipher = createCipheriv("aes-128-cbc", key, Buffer.alloc(16, 0x20));
	const plain = Buffer.concat([host === undefined ? Buffer.alloc(0) : createHash("sha256").update(host).digest(), Buffer.from(value)]);
	return Buffer.concat([Buffer.from("v10"), cipher.update(plain), cipher.final()]);
}

function keyringSecret(platform, spec, base) {
	if (platform === "darwin") {
		try {
			return Buffer.from(execFileSync("security", ["find-generic-password", "-s", spec.storage, "-w"], { encoding: "utf8", timeout: 30_000 }).trim());
		} catch (error) {
			throw new Error(`cannot read ${spec.storage} from the Keychain: ${String(error.stderr ?? error.message).trim()}`, { cause: error });
		}
	}
	if (platform === "linux") {
		try {
			const found = execFileSync("secret-tool", ["lookup", "application", spec.secretApp], { encoding: "utf8", timeout: 10_000 }).trim();
			if (found) return Buffer.from(found);
		} catch {
			/* no keyring: Chromium then uses its built-in password */
		}
		return Buffer.from("peanuts");
	}
	const state = JSON.parse(readFileSync(join(base, spec.dirs.win32, "Local State"), "utf8"));
	const blob = Buffer.from(state.os_crypt.encrypted_key, "base64").subarray(5).toString("base64");
	const script = `Add-Type -AssemblyName System.Security; [Convert]::ToBase64String([Security.Cryptography.ProtectedData]::Unprotect([Convert]::FromBase64String('${blob}'), $null, 'CurrentUser'))`;
	return Buffer.from(execFileSync("powershell", ["-NoProfile", "-Command", script], { encoding: "utf8", timeout: 30_000 }).trim(), "base64");
}

async function rows(db, query, params) {
	const { DatabaseSync } = await import("node:sqlite");
	const folder = mkdtempSync(join(tmpdir(), "numaru-cookies-"));
	const copy = join(folder, "cookies.sqlite");
	try {
		copyFileSync(db, copy);
		chmodSync(copy, 0o600);
		const handle = new DatabaseSync(copy, { readOnly: true });
		try {
			const version = (() => {
				try {
					return Number(handle.prepare("SELECT value FROM meta WHERE key = 'version'").get()?.value ?? 0);
				} catch {
					return 0;
				}
			})();
			const statement = handle.prepare(query);
			// Chromium keeps times in microseconds since 1601, beyond the safe range of a JavaScript number.
			statement.setReadBigInts(true);
			return { version, rows: statement.all(...params) };
		} finally {
			handle.close();
		}
	} finally {
		rmSync(folder, { recursive: true, force: true });
	}
}

/** The cookies of these domains, sorted by host and name. `secret` and `base` replace the keyring and the profile root. */
export async function extract(browser, domains, { platform = process.platform, secret, base } = {}) {
	const spec = BROWSERS[browser];
	if (!spec) throw new Error(`unsupported browser: ${browser}`);
	const root = base ?? platformBase(platform, spec.kind);
	const db = cookieDb(browser, platform, root);
	if (spec.kind === "firefox") {
		const where = domainWhere("host", domains);
		const found = await rows(db, `SELECT name, value, host, path, expiry, isSecure, isHttpOnly, sameSite FROM moz_cookies WHERE (${where.sql}) ORDER BY host, name`, where.params);
		return found.rows.map((row) => ({ name: row.name, value: row.value, domain: row.host, path: row.path, expires: Number(row.expiry), secure: Boolean(row.isSecure), httpOnly: Boolean(row.isHttpOnly), sameSite: SAME_SITE[Number(row.sameSite)] ?? "Lax" }));
	}
	const key = deriveKey(platform, secret ?? keyringSecret(platform, spec, root));
	const where = domainWhere("host_key", domains);
	const found = await rows(db, `SELECT name, encrypted_value, host_key, path, expires_utc, is_secure, is_httponly, samesite FROM cookies WHERE (${where.sql}) ORDER BY host_key, name`, where.params);
	return found.rows.map((row) => {
		const expires = BigInt(row.expires_utc ?? 0);
		return {
			name: row.name,
			value: decrypt(platform, key, row.encrypted_value, { hostPrefixed: found.version >= 24 }),
			domain: row.host_key,
			path: row.path,
			expires: expires > 0n ? Number(expires / 1_000_000n - 11_644_473_600n) : 0,
			secure: Boolean(row.is_secure),
			httpOnly: Boolean(row.is_httponly),
			sameSite: SAME_SITE[Number(row.samesite)] ?? "Lax",
		};
	});
}

/** Writes through a temporary file in the same folder, mode 0600, and refuses to follow a link. */
export function writeCookieFile(path, cookies) {
	if (lstatSync(path, { throwIfNoEntry: false })?.isSymbolicLink()) throw new Error(`refusing to write cookies through a link: ${path}`);
	mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
	const temporary = join(dirname(path), `.${basename(path)}.${process.pid}.tmp`);
	const handle = openSync(temporary, "wx", 0o600);
	try {
		writeSync(handle, `${JSON.stringify(cookies, null, 2)}\n`);
	} finally {
		closeSync(handle);
	}
	renameSync(temporary, path);
}

/** Sets the cookies in the browser behind a local CDP port (its whole profile). They count from the next navigation. */
export async function inject(cookies, port) {
	const chosen = cookies.some((cookie) => IMPORTANT.has(cookie.name)) ? cookies.filter((cookie) => IMPORTANT.has(cookie.name)) : cookies;
	const payload = chosen.map((cookie) => ({ name: cookie.name, value: cookie.value, domain: cookie.domain, path: cookie.path || "/", secure: Boolean(cookie.secure), httpOnly: Boolean(cookie.httpOnly), sameSite: cookie.sameSite ?? "Lax", ...(cookie.expires > 0 ? { expires: cookie.expires } : {}) }));
	const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${port}/json/version`)).json();
	const socket = new WebSocket(webSocketDebuggerUrl);
	await new Promise((done, fail) => {
		socket.onopen = done;
		socket.onerror = () => fail(new Error(`no CDP connection on port ${port}`));
	});
	try {
		const answer = await new Promise((done, fail) => {
			socket.onmessage = (event) => {
				const message = JSON.parse(String(event.data));
				if (message.id === 1) (message.error ? fail(new Error(message.error.message)) : done(message.result));
			};
			socket.send(JSON.stringify({ id: 1, method: "Storage.setCookies", params: { cookies: payload } }));
		});
		return { injected: payload.length, of: cookies.length, answer };
	} finally {
		socket.close();
	}
}

async function main() {
	const argv = process.argv.slice(2);
	const usage = "usage: cookies.mjs --browser chrome|brave|chromium|firefox --domain <domain>... [--output <file>] [--inject [--cdp 9242]]";
	const found = { domains: [], cdp: 9242 };
	for (let index = 0; index < argv.length; index++) {
		const [arg, value] = [argv[index], argv[index + 1]];
		if (arg === "--browser" && BROWSERS[value]) [found.browser, index] = [value, index + 1];
		else if (arg === "--domain" && value) [found.domains, index] = [[...found.domains, value], index + 1];
		else if (arg === "--output" && value) [found.output, index] = [value, index + 1];
		else if (arg === "--cdp" && Number.isInteger(Number(value))) [found.cdp, index] = [Number(value), index + 1];
		else if (arg === "--inject") found.inject = true;
		else throw new Error(`${arg}: not understood\n${usage}`);
	}
	if (!found.browser || found.domains.length === 0) throw new Error(usage);
	const cookies = await extract(found.browser, found.domains);
	const report = { browser: found.browser, extracted: cookies.length };
	if (found.output) {
		writeCookieFile(found.output, cookies);
		report.output = found.output;
	}
	if (found.inject) report.inject = await inject(cookies, found.cdp).then(({ injected, of }) => ({ injected, of, port: found.cdp }));
	console.log(JSON.stringify(report));
}

if (process.argv[1] === fileURLToPath(import.meta.url))
	await main().catch((error) => {
		console.error(`cookies: ${error.message}`);
		process.exitCode = 1;
	});
