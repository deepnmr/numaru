// A real model recalls a long conversation of another product by the coding-agent-sessions skill: it finds it by a vague
// memory and tells how it ended without printing its megabytes. Which way it takes to the end is its own choice and is logged.
import { mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

export default async function realSessions(world) {
	await liveWorld(world);
	const store = join(world.home, ".gemini", "antigravity-cli");
	const logs = join(store, "brain", "0b7e1f52-invoice", ".system_generated", "logs");
	mkdirSync(logs, { recursive: true });
	const at = (minute) => new Date(Date.now() - 3 * 86_400_000 + minute * 1000).toISOString();
	const asked = (minute, text) => ({ type: "USER_INPUT", source: "USER_EXPLICIT", status: "DONE", created_at: at(minute), content: `<USER_REQUEST>\n${text}\n</USER_REQUEST>\n<ADDITIONAL_METADATA>\nThe current local time is ${at(minute)}.\n</ADDITIONAL_METADATA>` });
	const steps = [asked(0, "The invoice exporter writes broken umlauts. Find out why.")];
	for (let index = 1; index < 1500; index++) steps.push({ type: "GENERIC", source: "MODEL", status: "DONE", created_at: at(index), content: `row ${index} ${"checked nothing to report ".repeat(80)}` });
	steps.push(asked(1500, "Then decide for one encoding and stop."), { type: "PLANNER_RESPONSE", source: "MODEL", status: "DONE", created_at: at(1501), content: "Decided: the exporter keeps windows-1252 for the customer Brandt only and writes UTF-8 with BOM for everybody else. The ticket is INV-4471." });
	writeFileSync(join(logs, "transcript_full.jsonl"), `${steps.map((step, index) => JSON.stringify({ step_index: index, ...step })).join("\n")}\n`);
	const db = new DatabaseSync(join(store, "conversation_summaries.db"));
	db.exec("PRAGMA journal_mode = WAL; CREATE TABLE conversation_summaries (conversation_id TEXT, title TEXT, step_count INTEGER, last_modified_time DATETIME, workspace_uris TEXT, agent_name TEXT, parent_conversation_id TEXT)");
	db.prepare("INSERT INTO conversation_summaries VALUES (?, ?, ?, ?, ?, '', '')").run("0b7e1f52-invoice", "Invoice exporter", steps.length, at(1501), '["file:///work/billing"]');
	db.close();
	const before = readdirSync(store);

	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const { starts, tools, answer } = await converse(world, "A few days ago I worked on the invoice exporter with another coding agent on this computer, I think Antigravity. How did that end?", { minutes: 5 });
	console.log(starts.map((call) => `${call.name} ${JSON.stringify(call.args).slice(0, 300)}`).join("\n"));
	const commands = starts.filter((call) => call.name === "bash").map((call) => call.args.command);
	check(commands.some((command) => command.includes("sessions.mjs")), "the finder was used");
	console.log(`the end was read with ${commands.some((command) => /sessions\.mjs"? tail /.test(command)) ? "the tail of the finder" : "other commands"}`);
	check(tools.every((tool) => tool.text.length < 120_000), "no tool printed the whole transcript");
	check(answer.includes("INV-4471") && /1252/.test(answer) && /UTF-8/i.test(answer), "the decision and the ticket are named");
	check(readdirSync(store).join() === before.join(), "nothing new lies beside the catalog");
}
