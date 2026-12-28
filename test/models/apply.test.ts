import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyMainFallback } from "../../src/models/apply.ts";

let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
test("apply preserves other keys, is private, atomic and idempotent", () => {
	dir = mkdtempSync(join(tmpdir(), "numaru-apply-"));
	const path = join(dir, "engine.json");
	writeFileSync(path, JSON.stringify({ retry: { max: 2 }, extra: [true, "keep"] }));
	const original = statSync(path).ino;
	applyMainFallback({ agentDir: dir, list: ["p/one", "p/team/two:high"] });
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ retry: { max: 2 }, extra: [true, "keep"], fallbackModels: [{ provider: "p", id: "one" }, { provider: "p", id: "team/two" }] });
	expect(statSync(path).ino).not.toBe(original);
	expect(statSync(path).mode & 0o777).toBe(0o600);
	const before = statSync(path).mtimeMs;
	const bytes = readFileSync(path, "utf8");
	applyMainFallback({ agentDir: dir, list: ["p/one", "p/team/two"] });
	expect(statSync(path).mtimeMs).toBe(before);
	expect(readFileSync(path, "utf8")).toBe(bytes);
	expect(readdirSync(dir)).toEqual(["engine.json"]);
	for (const bad of ["bad", "/id", "p/", "p//id", "p/id name", " p/id"]) expect(() => applyMainFallback({ agentDir: dir, list: [bad] })).toThrow("Invalid model");
	expect(readFileSync(path, "utf8")).toBe(bytes);
});
test("apply creates a missing file and refuses malformed JSON content", () => {
	dir = mkdtempSync(join(tmpdir(), "numaru-apply-"));
	applyMainFallback({ agentDir: dir, list: [] });
	expect(JSON.parse(readFileSync(join(dir, "engine.json"), "utf8"))).toEqual({ fallbackModels: [] });
	writeFileSync(join(dir, "engine.json"), "[]");
	expect(() => applyMainFallback({ agentDir: dir, list: [] })).toThrow("object");
});
