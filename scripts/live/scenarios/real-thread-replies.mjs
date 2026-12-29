// Two sessions of a real model that may answer each other end the exchange by themselves: nothing else stops them, so
// they must not thank each other without end. Counts what went back and forth.
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, liveWorld } from "../lib.mjs";

const quietMs = 75_000;
const mostMs = 6 * 60_000;
export default async function realThreadReplies(world) {
	await liveWorld(world);
	world.extraEnv.NUMARU_THREAD_IDLE_MS = String(quietMs + 30_000);
	const run = await askReal(
		world,
		'Open two more sessions beside this one with thread_create. First open one called bob, without a prompt. Then open one called alice with this prompt: "Introduce yourself to the session called bob with thread_send and ask it what it would like to work on today." Do not wait for them; tell me when both are open.',
	);
	checkRequestedModel(run);
	const file = join(world.agentDir(), "gateway", "gateway.sqlite");
	const look = () => {
		const store = new DatabaseSync(file, { readOnly: true });
		try {
			const names = Object.fromEntries(store.prepare("SELECT id, name FROM sessions").all().map(({ id, name }) => [`session:${id}`, name]));
			const rows = store.prepare("SELECT sender, target, hop, body, created_at FROM messages ORDER BY created_at").all();
			const pids = store.prepare("SELECT pid FROM sessions WHERE socket IS NOT NULL").all().map(({ pid }) => Number(pid));
			return { rows: rows.map((row) => ({ ...row, from: names[row.sender] ?? row.sender, to: names[`session:${row.target}`] ?? row.target })), pids };
		} finally {
			store.close();
		}
	};
	const from = Date.now();
	let seen = look();
	try {
		for (;;) {
			await new Promise((done) => setTimeout(done, 3000));
			seen = look();
			const last = Math.max(from, ...seen.rows.map(({ created_at }) => Number(created_at)));
			if (seen.rows.some(({ from: who }) => who === "alice") && Date.now() - last >= quietMs) break;
			check(Date.now() - from < mostMs, `still talking after ${mostMs / 60_000} minutes: ${seen.rows.length} messages`);
		}
	} finally {
		for (const pid of seen.pids) {
			try {
				process.kill(pid, "SIGTERM");
			} catch {
				// Gone already.
			}
		}
	}
	const between = seen.rows.filter(({ from: a, to: b }) => [a, b].sort().join() === "alice,bob");
	check(between.length >= 1, `alice wrote to bob: ${JSON.stringify(seen.rows).slice(0, 800)}`);
	const way = (a, b) => between.filter(({ from: x, to: y }) => x === a && y === b).length;
	console.log(
		`messages alice->bob: ${way("alice", "bob")}, bob->alice: ${way("bob", "alice")}, others: ${seen.rows.length - between.length}, highest hop: ${Math.max(...between.map(({ hop }) => Number(hop)))}`,
	);
	for (const row of seen.rows) console.log(`  ${row.from} -> ${row.to} hop ${row.hop}: ${String(row.body).replace(/\s+/g, " ").slice(0, 140)}`);
}
