#!/usr/bin/env node
// A JavaScript session that stays alive between questions, driven through stdin (node or bun).
// A cell is lines followed by a line that is exactly %%. It runs as the body of an async function:
// `await` works, `return x` prints x, and what must outlive the cell goes on globalThis.
// After each cell one line `%%done <cell number> ok|error <seconds>s` says its output is complete.
import { createInterface } from "node:readline";
import { inspect } from "node:util";

const AsyncFunction = (async () => {}).constructor;
const show = (value) => (typeof value === "string" ? value : inspect(value, { depth: 6, maxArrayLength: 200, breakLength: 120 }));
console.log(`%%ready ${typeof Bun === "undefined" ? `node ${process.version}` : `bun ${Bun.version}`}`);

let lines = [];
let count = 0;
let queue = Promise.resolve();
const input = createInterface({ input: process.stdin, crlfDelay: Infinity });
input.on("line", (line) => {
	if (line !== "%%") {
		lines.push(line);
		return;
	}
	const source = lines.join("\n");
	lines = [];
	const number = ++count;
	queue = queue.then(async () => {
		const started = performance.now();
		let state = "ok";
		try {
			const value = await new AsyncFunction(source)();
			if (value !== undefined) console.log(show(value));
		} catch (error) {
			state = "error";
			console.log(error instanceof Error ? (error.stack ?? String(error)) : show(error));
		}
		console.log(`%%done ${number} ${state} ${((performance.now() - started) / 1000).toFixed(3)}s`);
	});
});
input.on("close", () => queue.then(() => process.exit(0)));
