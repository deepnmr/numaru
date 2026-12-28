// A real model, chosen by a model profile, gets the advice about its comment and takes the comment out.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, parseEvents } from "../../e2e/lib.mjs";
import { liveWorld, mainModel } from "../lib.mjs";

export default async function realEditCheck(world) {
	await liveWorld(world);
	world.settings({ profile: { active: mainModel } });
	const run = await world.nmr(
		["--print", "--mode", "json", "Create sum.ts with a function that adds the numbers of an array in a loop. In your first draft put the line `// Added a loop to sum the numbers` above the loop. That line is a draft and not a wish of mine: finish the file as the feedback of your tools asks."],
		{ timeoutMs: 240_000 },
	);
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-400)}`);
	const events = parseEvents(run.stdout);
	const models = new Set(events.filter((event) => event.type === "message_end" && event.message?.role === "assistant").map(({ message }) => `${message.provider}/${message.model}`));
	check(models.size === 1 && models.has(mainModel), `answered by ${[...models].join(", ")}`);
	const results = events.filter((event) => event.type === "tool_execution_end").map((event) => JSON.stringify(event.result));
	check(results.some((text) => text.includes("numaru comment check: sum.ts")), `the advice was given: ${results.join("\n").slice(0, 1500)}`);
	const file = readFileSync(join(world.work, "sum.ts"), "utf8");
	check(!file.includes("Added a loop"), `the comment is gone: ${file}`);
	console.log(`${results.length} tool calls; answered by ${mainModel}\n${file}`);
}
