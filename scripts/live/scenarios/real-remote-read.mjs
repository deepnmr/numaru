// A read-only helper with a real model answers from GitHub's own data, which it reads without a shell.
import { check } from "../../e2e/lib.mjs";
import { askReal, checkRequestedModel, childModel, liveWorld } from "../lib.mjs";

export default async function realRemoteRead(world) {
	await liveWorld(world);
	world.settings({ models: { categories: { default: [childModel] } } });
	const run = await askReal(
		world,
		'Call the task tool once with one task: agent "explore", prompt "From GitHub\'s data for the public repository cli/cli, report its license (SPDX id) and the path of the file that defines the Go function NewCmdRoot. Name the source of each." Then tell me what the helper replied. Do not search or fetch yourself.',
	);
	checkRequestedModel(run);
	const outcome = run.tools.filter((tool) => tool.toolName === "task").flatMap((call) => call.result?.details?.outcomes ?? call.result?.details ?? [])[0];
	check(outcome?.state === "completed", `the helper ended: ${JSON.stringify(outcome).slice(0, 400)}`);
	check(/\bMIT\b/.test(outcome.text), `the helper found the license: ${outcome.text.slice(0, 600)}`);
	check(outcome.text.includes("pkg/cmd/root/root.go"), `the helper found the file: ${outcome.text.slice(0, 600)}`);
	console.log(`helper: ${outcome.text.trim().slice(0, 600)}`);
}
