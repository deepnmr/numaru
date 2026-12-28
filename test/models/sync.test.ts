import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { syncIsDue, syncOpencodex } from "../../src/models/sync.ts";

const fixture = readFileSync(new URL("./fixtures/opencodex-pi.json", import.meta.url), "utf8");
let dir = "";
afterEach(() => { if (dir) rmSync(dir, { recursive: true, force: true }); });
const setup = () => { dir = mkdtempSync(join(tmpdir(), "numaru-sync-")); return join(dir, "models.json"); };

test("sync merges only opencodex atomically and privately; repeat leaves bytes and mtime unchanged", async () => {
	const path = setup();
	const custom = { baseUrl: "https://example.invalid", models: [{ id: "keep", extra: [1, true] }] };
	writeFileSync(path, JSON.stringify({ customSetting: ["keep"], providers: { custom, opencodex: { old: true } } }));
	const inode = statSync(path).ino;
	const run = async (command: string, args: string[]) => { expect(command).toBe("exporter"); expect(args).toEqual(["export", "--client", "pi", "--json"]); return { code: 0, stdout: fixture }; };
	expect(await syncOpencodex({ agentDir: dir, run, command: "exporter" })).toEqual({ status: "synced" });
	expect(JSON.parse(readFileSync(path, "utf8"))).toEqual({ customSetting: ["keep"], providers: { custom, opencodex: JSON.parse(fixture).providers.opencodex } });
	expect(statSync(path).mode & 0o777).toBe(0o600);
	expect(statSync(path).ino).not.toBe(inode);
	const before = statSync(path).mtimeMs;
	const bytes = readFileSync(path, "utf8");
	expect(await syncOpencodex({ agentDir: dir, run, command: "exporter" })).toEqual({ status: "unchanged" });
	expect(statSync(path).mtimeMs).toBe(before);
	expect(readFileSync(path, "utf8")).toBe(bytes);
	expect(readdirSync(dir).sort()).toEqual([".models-sync.json", "models.json"]);
	expect(syncIsDue({ agentDir: dir, maxAgeHours: 12 })).toBe(false);
	expect(syncIsDue({ agentDir: dir, maxAgeHours: 12, now: Date.now() + 13 * 3600000 })).toBe(true);
});

test("missing command skips and malformed or secret output fails without touching any file", async () => {
	const path = setup();
	writeFileSync(path, "{\"providers\":{\"custom\":{}}}");
	const before = readFileSync(path, "utf8");
	const time = statSync(path).mtimeMs;
	for (const run of [async () => { throw Object.assign(new Error("missing"), { code: "ENOENT" }); }, async () => ({ code: 127, stdout: "" })]) {
		const result = await syncOpencodex({ agentDir: dir, run });
		expect(result.status).toBe("skipped");
		expect(result.reason).toContain("unavailable");
	}
	const invalid = ["garbage", "[]", "{}", '{"providers":[]}', '{"providers":{"other":{}}}', fixture.replace('"contextWindow": 128000', '"contextWindow": "bad"'), fixture.replace('"apiKey": "opencodex-local"', '"apiKey": "unknown-secret-value"'), fixture.replace("opencodex-local", `sk-${"a".repeat(30)}`), fixture.replace('"baseUrl": "http://127.0.0.1:1455/v1"', '"baseUrl": "not-a-url"'), fixture.replace('"id": "example-model"', '"id": null')];
	for (const stdout of invalid) expect((await syncOpencodex({ agentDir: dir, run: async () => ({ code: 0, stdout }) })).status).toBe("failed");
	expect((await syncOpencodex({ agentDir: dir, run: async () => ({ code: 1, stdout: fixture }) })).status).toBe("failed");
	expect(readFileSync(path, "utf8")).toBe(before);
	expect(statSync(path).mtimeMs).toBe(time);
	expect(readdirSync(dir)).toEqual(["models.json"]);
});

test("fresh missing catalog and invalid stamps are due; environment keys are accepted", async () => {
	const path = setup();
	expect(syncIsDue({ agentDir: dir, maxAgeHours: 12 })).toBe(true);
	const stdout = fixture.replace("opencodex-local", "OPENCODEX_API_KEY");
	expect((await syncOpencodex({ agentDir: dir, run: async () => ({ code: 0, stdout }) })).status).toBe("synced");
	expect(statSync(path).mode & 0o777).toBe(0o600);
	writeFileSync(join(dir, ".models-sync.json"), "not json");
	expect(syncIsDue({ agentDir: dir, maxAgeHours: 12 })).toBe(true);
});

test("a real export of the proxy (trimmed) is accepted with the keys this code does not know", async () => {
	setup();
	const real = readFileSync(new URL("./fixtures/opencodex-pi-real.json", import.meta.url), "utf8");
	expect(await syncOpencodex({ agentDir: dir, run: async () => ({ code: 0, stdout: real }), command: "exporter" })).toEqual({ status: "synced" });
	const written = JSON.parse(readFileSync(join(dir, "models.json"), "utf8"));
	expect(written.providers.opencodex).toEqual(JSON.parse(real).providers.opencodex);
	expect(written.providers.opencodex.models.length).toBe(3);
	expect(Object.keys(written.providers.opencodex)).toContain("compat");
});

test("an export with a key that is neither a placeholder nor an environment reference is refused", async () => {
	const path = setup();
	const document = JSON.parse(fixture);
	document.providers.opencodex.apiKey = "plain-value-that-is-not-a-placeholder";
	expect((await syncOpencodex({ agentDir: dir, run: async () => ({ code: 0, stdout: JSON.stringify(document) }), command: "exporter" })).status).toBe("failed");
	expect(() => statSync(path)).toThrow();
});
