#!/usr/bin/env node
// node scripts/pack-npm.mjs --engine <mitdol.tgz> --out <folder>
// Builds the npm package: one install command and one bundle that includes the engine.
import { execFileSync } from "node:child_process";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { untar } from "./install/archive.mjs";
import { docs } from "./pack-docs.mjs";

const root = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const { values } = parseArgs({ options: { engine: { type: "string" }, out: { type: "string" } } });
if (!values.engine || !values.out) throw new Error("Usage: pack-npm.mjs --engine <mitdol.tgz> --out <folder>");
const source = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));
const engine = JSON.parse(untar(readFileSync(values.engine)).get("package/package.json").toString()).version;
const out = resolve(values.out);
mkdirSync(out, { recursive: true });
const stage = mkdtempSync(join(tmpdir(), "numaru-npm-"));
try {
	execFileSync(process.execPath, [join(root, "scripts/pack.mjs"), "--with-engine", resolve(values.engine), "--out", stage], { cwd: root });
	for (const [from, to] of [
		["npm/numaru.mjs", "numaru.mjs"],
		["scripts/install/install.mjs", "install.mjs"],
		["scripts/install/archive.mjs", "archive.mjs"],
		["scripts/install/release-keys.mjs", "release-keys.mjs"],
		["LICENSE", "LICENSE"],
		["NOTICE", "NOTICE"],
		...docs.map((name) => [name, name]),
	]) {
		mkdirSync(dirname(join(stage, to)), { recursive: true });
		copyFileSync(join(root, from), join(stage, to));
	}
	const { name, version, description, license, repository, homepage, bugs, engines } = source;
	const bundle = `numaru-${version}.tgz`;
	const manifest = {
		name, version, description, license, repository, homepage, bugs, engines,
		type: "module",
		keywords: ["coding-agent", "ai", "cli", "agent"],
		config: { engine },
		bin: { numaru: "numaru.mjs" },
		files: ["numaru.mjs", "install.mjs", "archive.mjs", "release-keys.mjs", bundle, "NOTICE", ...docs],
		os: ["darwin", "linux", "win32"],
	};
	writeFileSync(join(stage, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
	execFileSync(process.platform === "win32" ? "npm.cmd" : "npm", ["pack", "--silent", "--offline", "--ignore-scripts", "--pack-destination", out], { cwd: stage, stdio: ["ignore", "ignore", "inherit"] });
	const packed = join(out, bundle);
	if (!existsSync(packed)) throw new Error(`npm pack did not write ${packed}`);
	console.log(packed);
} finally {
	rmSync(stage, { recursive: true, force: true });
}
