import { check } from "../lib.mjs";

export default async function featureToggle(world) {
	const on = await world.ask("hello");
	check(on.code === 0, `exit ${on.code}: ${on.stderr.slice(-300)}`);
	const before = world.offeredTools();
	check(before.includes("todo") && before.includes("memory"), `todo and memory are offered by default: ${before.join(",")}`);

	world.settings({ disabled: ["todo", "no-such-feature"] });
	const off = await world.ask("hello again");
	check(off.code === 0, `exit ${off.code} with a feature turned off: ${off.stderr.slice(-300)}`);
	const after = world.offeredTools();
	check(!after.includes("todo"), `todo is not offered when disabled: ${after.join(",")}`);
	check(after.includes("memory"), "memory still works when todo is disabled");
	const prompt = world.modelLog().filter((record) => record.kind === "system").at(-1)?.systemPrompt ?? "";
	check(!prompt.includes("## Todo"), "the disabled feature adds nothing to the system prompt");
}
