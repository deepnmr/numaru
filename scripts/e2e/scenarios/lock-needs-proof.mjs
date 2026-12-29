// The lock of the memory on the real engine: one that a crash left does not block a session, and one that a slow but
// living process holds is not taken from it.
import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function lockNeedsProof(world) {
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
	const save = async (name) => {
		const from = world.modelLog().length;
		world.script([{ match: "^keep", toolCalls: [{ name: "memory", arguments: { op: "save", name, description: `About ${name}`, body: `Body of ${name}.` } }] }]);
		const run = await world.ask("keep this");
		equal(run.code, 0, run.stderr);
		const result = world.modelLog().slice(from).flatMap((entry) => entry.toolResults ?? []).find(({ toolName }) => toolName === "memory");
		check(result, "the memory tool answered");
		return result.text;
	};
	await save("first-note");
	const memory = join(world.home, ".numaru", "memory");
	const folder = readdirSync(memory, { recursive: true }).map(String).find((name) => name.endsWith("/locks"));
	check(folder, "the folder of the lock is there");
	const lock = join(memory, folder, "write");
	const saved = () => readdirSync(memory, { recursive: true }).map(String).filter((name) => /notes\/[a-z]+-note\.md$/.test(name)).length;
	const leave = (text, seconds) => {
		writeFileSync(lock, text, { mode: 0o600 });
		utimesSync(lock, Date.now() / 1000 - seconds, Date.now() / 1000 - seconds);
	};
	equal(saved(), 1, "the first note");

	// Killed between creating the lock and writing into it.
	leave("", 10);
	await save("second-note");
	equal(saved(), 2, "an empty lock is cleared");
	check(!existsSync(lock), "and given back");

	// Slower than any time limit, but alive.
	const owner = spawn("sleep", ["120"], { stdio: "ignore" });
	try {
		await new Promise((done) => owner.once("spawn", done));
		const text = `${owner.pid} 00000000-0000-4000-8000-000000000000 - ${Date.now() - 600_000}`;
		// Written now, so that the process is older than its lock.
		leave(text, 0);
		const refused = await save("third-note");
		check(refused.includes(`Process ${owner.pid} (sleep) has held`), `the owner is named: ${refused}`);
		equal(readFileSync(lock, "utf8"), text, "the owner keeps its lock");
		equal(saved(), 2, "nothing was written meanwhile");
	} finally {
		owner.kill("SIGKILL");
	}
	await save("fourth-note");
	equal(saved(), 3, "a killed owner frees the lock");
}
