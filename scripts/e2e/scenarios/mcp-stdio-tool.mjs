import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, repoRoot } from "../lib.mjs";

export default async function mcpStdioTool(world) {
	const server = join(repoRoot, "scripts", "e2e", "fixtures", "mcp-echo-server.mjs");
	const added = await world.nmr(["mcp", "add", "echo-test", "--exposure", "direct", "--", process.execPath, server]);
	check(added.code === 0, `mcp add exit ${added.code}: ${added.stdout}${added.stderr}`);
	const config = join(world.agentDir(), "mcp.json");
	check(existsSync(config) && readFileSync(config, "utf8").includes("echo-test"), "the server is saved in .numaru/agent/mcp.json");

	const listed = await world.nmr(["mcp", "list", "--json"]);
	check(listed.code === 0 && listed.stdout.includes("echo_marker"), `mcp list shows the server's tool: ${listed.stdout.slice(0, 300)}${listed.stderr.slice(0, 200)}`);

	// First run: learn the name under which the engine offers the server's tool to the model.
	const probe = await world.ask("hello");
	check(probe.code === 0, `probe exit ${probe.code}: ${probe.stderr.slice(-300)}`);
	const name = world.offeredTools().find((tool) => tool.includes("echo_marker"));
	check(name !== undefined, `the model is offered the server's tool: ${world.offeredTools().join(",")}`);

	world.script([{ match: "^call the server$", toolCalls: [{ name, arguments: { text: "from-model" } }] }]);
	const run = await world.ask("call the server");
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-300)}`);
	check(run.answer.includes("MCP-MARK:from-model"), `the model received the server's result: ${run.answer}`);
}
