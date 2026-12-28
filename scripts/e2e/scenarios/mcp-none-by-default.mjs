import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../lib.mjs";

export default async function mcpNoneByDefault(world) {
	const run = await world.ask("hello");
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-300)}`);
	const listed = await world.nmr(["mcp", "list", "--json"]);
	const config = join(world.agentDir(), "mcp.json");
	const servers = existsSync(config) ? Object.keys(JSON.parse(readFileSync(config, "utf8")).mcpServers ?? {}) : [];
	check(servers.length === 0, `a fresh setup has no MCP server configured: ${servers.join(",")}`);
	let parsed;
	try {
		parsed = JSON.parse(listed.stdout);
	} catch {
		parsed = undefined;
	}
	const count = Array.isArray(parsed) ? parsed.length : Array.isArray(parsed?.servers) ? parsed.servers.length : /no mcp servers/i.test(listed.stdout + listed.stderr) ? 0 : -1;
	check(count === 0, `mcp list reports no server: ${(listed.stdout + listed.stderr).slice(0, 300)}`);
	check(!world.offeredTools().some((tool) => /mcp/i.test(tool) && tool !== "mcp"), `no MCP server tool is offered: ${world.offeredTools().join(",")}`);
}
