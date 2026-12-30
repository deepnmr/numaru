import { createInterface } from "node:readline";
import { createClient } from "./sdk.mjs";
import { operations } from "./surface.mjs";

// Only named reads. Never pass an MCP argument to the CLI parser (which can open files).
export function createMcp(deps = {}) {
	const client = createClient({ ...deps, readOnly: true });
	const tools = new Map();
	for (const { namespace, method, description, input, readOnly } of operations) {
		if (!readOnly || (namespace === "api" && method !== "rate")) continue;
		const name = `github_${namespace}_${method}`;
		tools.set(name, { call: client[namespace][method], spec: { name, description, inputSchema: input, annotations: { readOnlyHint: true } } });
	}
	return async (message) => {
		const { id, method, params } = message ?? {};
		const envelope = { jsonrpc: "2.0", id: id ?? null };
		const fail = (code, message) => ({ ...envelope, error: { code, message } });
		if (message?.jsonrpc !== "2.0" || typeof method !== "string" || (id !== undefined && !["number", "string"].includes(typeof id))) return fail(-32600, "Invalid request");
		if (id === undefined) return;
		if (method === "initialize") {
			const versions = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];
			const protocolVersion = versions.includes(params?.protocolVersion) ? params.protocolVersion : versions[0];
			return { ...envelope, result: { protocolVersion, capabilities: { tools: {} }, serverInfo: { name: "numaru-github", version: "1" } } };
		}
		if (method === "ping") return { ...envelope, result: {} };
		if (method === "tools/list") return { ...envelope, result: { tools: Array.from(tools.values(), (tool) => tool.spec) } };
		if (method !== "tools/call") return fail(-32601, "Unknown method");
		const tool = tools.get(params?.name);
		if (!tool) return fail(-32602, "Unknown or disabled tool");
		try {
			const result = await tool.call(params.arguments);
			return { ...envelope, result: { content: [{ type: "text", text: JSON.stringify(result) }] } };
		} catch (error) {
			return { ...envelope, result: { isError: true, content: [{ type: "text", text: JSON.stringify({ kind: error.kind ?? "error" }) }] } };
		}
	};
}
export async function serve(flags) {
	if (flags.some((flag) => flag !== "--read-only")) {
		process.stderr.write("Usage: github.mjs mcp [--read-only]\n");
		process.exitCode = 2;
		return;
	}
	const dispatch = createMcp();
	for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
		let response;
		try {
			response = await dispatch(JSON.parse(line));
		} catch {
			response = { jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse error" } };
		}
		if (response) process.stdout.write(`${JSON.stringify(response)}\n`);
	}
}
