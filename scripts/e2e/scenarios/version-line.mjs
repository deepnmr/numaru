import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, repoRoot } from "../lib.mjs";

export default async function versionLine(world) {
	const layer = JSON.parse(readFileSync(join(repoRoot, "layer.json"), "utf8"));
	const result = await world.nmr(["--version"]);
	check(result.code === 0, `exit ${result.code}: ${result.stderr}`);
	const line = result.stdout.trim();
	check(new RegExp(`^numaru ${layer.version.replaceAll(".", "\\.")} \\(mitdol \\d+\\.\\d+\\.\\d+-\\d+\\)$`).test(line), `unexpected version line: ${line}`);
}
