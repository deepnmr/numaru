#!/usr/bin/env node
// A minimal Model Context Protocol server over stdio for the end-to-end scenarios:
// newline-delimited JSON-RPC 2.0 with initialize, tools/list and tools/call for one tool, "echo_marker".
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const tool = {
	name: "echo_marker",
	description: "Returns the given text with a fixed marker in front",
	inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"], additionalProperties: false },
};

createInterface({ input: process.stdin }).on("line", (line) => {
	let request;
	try {
		request = JSON.parse(line);
	} catch {
		return;
	}
	if (request.id === undefined) return; // a notification needs no answer
	if (request.method === "initialize") {
		send({ jsonrpc: "2.0", id: request.id, result: { protocolVersion: request.params?.protocolVersion ?? "2025-03-26", capabilities: { tools: {} }, serverInfo: { name: "echo-test", version: "1.0.0" } } });
	} else if (request.method === "tools/list") {
		send({ jsonrpc: "2.0", id: request.id, result: { tools: [tool] } });
	} else if (request.method === "tools/call" && request.params?.name === tool.name) {
		send({ jsonrpc: "2.0", id: request.id, result: { content: [{ type: "text", text: `MCP-MARK:${request.params.arguments?.text ?? ""}` }] } });
	} else if (request.method === "ping") {
		send({ jsonrpc: "2.0", id: request.id, result: {} });
	} else {
		send({ jsonrpc: "2.0", id: request.id, error: { code: -32601, message: `unknown method ${request.method}` } });
	}
});
