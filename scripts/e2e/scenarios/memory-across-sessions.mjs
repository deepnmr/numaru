import { dirname } from "node:path";
import { statSync } from "node:fs";
import { check, equal } from "../lib.mjs";

export default async function memoryAcrossSessions(world) {
	const marker = "orbitmemorymarker";
	world.script([{ match: "remember", toolCalls: [{ name: "memory", arguments: { op: "save", name: "orbit-note", description: "Orbit decisions", body: `Keep ${marker} for next time.` } }] }]);
	const first = await world.ask("remember this decision");
	check(first.code === 0, first.stderr);
	const firstSessions = world.sessionFiles();
	check(firstSessions.length === 1, "first process created one session");
	const offset = world.modelLog().length;
	// The request ends with the hidden notice of the memory, which names the note that matches "decision".
	world.script([{ match: "Possibly relevant to this request:\norbit-note - Orbit decisions", toolCalls: [{ name: "memory", arguments: { op: "search", query: marker } }] }]);
	const second = await world.ask("recall the decision");
	check(second.code === 0, second.stderr);
	check(second.pid !== first.pid, "new process");
	check(world.sessionFiles().some((file) => !firstSessions.includes(file)), "new session file");
	const log = world.modelLog().slice(offset);
	const results = log.filter((entry) => entry.kind === "request").flatMap((entry) => entry.toolResults ?? []);
	const result = results.find((entry) => entry.toolName === "memory");
	check(result !== undefined, "second process model saw memory result");
	const hits = JSON.parse(result.text);
	check(hits[0]?.note.name === "orbit-note" && hits[0]?.excerpt.includes(marker), "search result names note with marker excerpt");
	check(log.some((entry) => entry.kind === "system" && entry.systemPrompt.includes("## Memory\n") && entry.systemPrompt.includes("orbit-note - Orbit decisions")), "second process prompt contains memory section");
	equal(statSync(hits[0].note.path).mode & 0o777, 0o600, "note mode");
	let dir = dirname(hits[0].note.path);
	for (let i = 0; i < 4; i++) { equal(statSync(dir).mode & 0o777, 0o700, "folder mode"); dir = dirname(dir); }
}
