// How one request leaves the machine. `curl_cffi` sends it with a real browser's TLS fingerprint through impersonate.py;
// `node` is a plain fetch with matching headers, without impersonation, for hosts where Python is not set up and for tests.
import { spawn, spawnSync } from "node:child_process";
import { existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
export const home = () => join(process.env.NUMARU_HOME || join(homedir(), ".numaru"), "ultimate-browsing");
const venvPython = () => join(home(), "venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
export const python = () => process.env.NUMARU_UB_PYTHON || (existsSync(venvPython()) ? venvPython() : "python3");

const AGENTS = [
	[/ios/, "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1"],
	[/android/, "Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36"],
	[/^safari/, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15"],
	[/^firefox/, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:133.0) Gecko/20100101 Firefox/133.0"],
	[/^edge/, "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.0.0"],
	[/./, "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36"],
];

function viaPython(request, timeout) {
	return new Promise((resolve) => {
		const child = spawn(python(), [join(here, "impersonate.py")], { stdio: ["pipe", "pipe", "pipe"] });
		let out = "";
		let err = "";
		const timer = setTimeout(() => child.kill("SIGKILL"), (timeout + 10) * 1000);
		child.stdout.on("data", (chunk) => (out += chunk));
		child.stderr.on("data", (chunk) => (err += chunk));
		child.on("error", (error) => (clearTimeout(timer), resolve({ error: `python unavailable: ${error.message}` })));
		child.on("close", () => {
			clearTimeout(timer);
			try {
				resolve(JSON.parse(out));
			} catch {
				resolve({ error: `impersonate.py gave no answer: ${err.trim().split("\n").at(-1) ?? ""}`.slice(0, 300) });
			}
		});
		// A program that ends before it has read this breaks the pipe; "close" then tells why.
		child.stdin.on("error", () => {});
		child.stdin.end(JSON.stringify(request));
	});
}

async function viaNode({ url, impersonate, headers, timeout }) {
	try {
		const response = await fetch(url, { headers: { "User-Agent": AGENTS.find(([test]) => test.test(impersonate ?? ""))[1], ...headers }, redirect: "follow", signal: AbortSignal.timeout(timeout * 1000) });
		const cookies = Object.fromEntries(response.headers.getSetCookie().map((line) => line.split(";")[0].split("=")).map(([name, ...value]) => [name.trim(), value.join("=")]));
		return { status: response.status, url: response.url, headers: Object.fromEntries(response.headers), cookies, text: await response.text() };
	} catch (error) {
		return { error: `${error.name}:${String(error.cause?.message ?? error.message).slice(0, 200)}` };
	}
}

/** A GET that resolves to `{ status, url, headers, cookies, text }` or `{ error }`; it never throws. */
export function get(kind, { url, impersonate = "chrome", headers = {}, timeout = 25 }) {
	return kind === "node" ? viaNode({ url, impersonate, headers, timeout }) : viaPython({ url, impersonate, headers, timeout }, timeout);
}

/** Puts curl_cffi into a virtual environment in numaru's own folder. Nothing is installed globally. */
export function install() {
	const folder = home();
	mkdirSync(folder, { recursive: true, mode: 0o700 });
	const steps = [
		[process.env.NUMARU_UB_BASE_PYTHON || "python3", ["-m", "venv", join(folder, "venv")]],
		// The newest release this Python can take; targets that need 0.15 or newer then fail alone, in the trace.
		[venvPython(), ["-m", "pip", "install", "--quiet", "--upgrade", "curl_cffi"]],
	];
	for (const [command, args] of steps) {
		const done = spawnSync(command, args, { stdio: "inherit" });
		if (done.status !== 0) throw new Error(`${command} ${args.join(" ")} failed`);
	}
	return venvPython();
}
