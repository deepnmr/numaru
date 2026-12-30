#!/usr/bin/env node
// A client of the Debug Adapter Protocol for a debugger that speaks it (lldb-dap, debugpy, dlv dap, js-debug): one
// command a line on stdin, bounded text on stdout. Run it as a background job, write commands to it, and watch for the
// lines that begin with STOP: and EXIT:. What the program prints comes as OUT: lines.
//   launch <adapter> [adapter arguments... --] <program> [arguments...]    attach <host:port>
//   break <file>:<line>   rmbreak <file>:<line>   continue   next   step   stepin   stepout   pause
//   stack [limit]   scopes   vars <ref>   eval <expression>   threads   sessions   terminate   quit
// Tables are tab separated with a header, at most 100 rows and 32 KB; what is left out is said on a TRUNCATED: line.
// Errors are one line: ERR: <invalid-args|no-session|adapter-failed|unverified-breakpoint|timeout|terminated|adapter-error>.
// Every request waits DAP_TIMEOUT_MS (15000) at most; DAP_DEBUG=1 writes the protocol to stderr.
import { spawn } from "node:child_process";
import { connect } from "node:net";
import { basename, resolve } from "node:path";
import { createInterface } from "node:readline";

const MAX_ROWS = 100;
const MAX_BYTES = 32 * 1024;
const TIMEOUT = Number(process.env.DAP_TIMEOUT_MS) || 15_000;
const debug = process.env.DAP_DEBUG === "1";
const say = (text) => process.stdout.write(`${text}\n`);
class Failure extends Error {
	constructor(kind, message) {
		super(message);
		this.kind = kind;
	}
}
const fail = (kind, message) => {
	throw new Failure(kind, message);
};

/** Rows as a table that never grows past the limits. */
function table(header, rows) {
	const lines = [header.join("\t")];
	let bytes = Buffer.byteLength(lines[0]);
	let dropped = 0;
	let droppedBytes = 0;
	for (const row of rows) {
		const line = row.map((cell) => String(cell ?? "").replace(/[\t\n\r]+/g, " ")).join("\t");
		const size = Buffer.byteLength(line) + 1;
		if (lines.length > MAX_ROWS || bytes + size > MAX_BYTES) {
			dropped++;
			droppedBytes += size;
			continue;
		}
		lines.push(line);
		bytes += size;
	}
	say(lines.join("\n"));
	if (dropped) say(`TRUNCATED: rows dropped=${dropped} bytes dropped=${droppedBytes}`);
}

let session;
const breakpoints = new Map();

function open(stream, input, child) {
	const state = { seq: 1, pending: new Map(), waiters: [], buffer: Buffer.alloc(0), phase: "starting", thread: undefined, frame: undefined, child, events: [] };
	const send = (message) => {
		const body = JSON.stringify({ seq: state.seq++, ...message });
		if (debug) process.stderr.write(`-> ${body}\n`);
		input.write(`Content-Length: ${Buffer.byteLength(body)}\r\n\r\n${body}`);
	};
	state.request = (command, args = {}) =>
		new Promise((done, refuse) => {
			if (state.phase === "gone") return refuse(new Failure("terminated", "the debug session has ended"));
			const seq = state.seq;
			const timer = setTimeout(() => {
				state.pending.delete(seq);
				refuse(new Failure("timeout", `${command} had no answer within ${TIMEOUT} ms; the session is still there`));
			}, TIMEOUT);
			state.pending.set(seq, { done, refuse, timer, command });
			send({ type: "request", command, arguments: args });
		});
	state.event = (name, test = () => true) =>
		new Promise((done, refuse) => {
			const seen = state.events.find((event) => event.event === name && test(event));
			if (seen) return done(seen);
			if (state.phase === "gone") return refuse(new Failure("terminated", "the debug session has ended"));
			const timer = setTimeout(() => refuse(new Failure("timeout", `no ${name} event within ${TIMEOUT} ms`)), TIMEOUT);
			state.waiters.push({ name, test, done: (event) => (clearTimeout(timer), done(event)), refuse: (error) => (clearTimeout(timer), refuse(error)) });
		});
	stream.on("data", (chunk) => {
		state.buffer = Buffer.concat([state.buffer, chunk]);
		for (;;) {
			const end = state.buffer.indexOf("\r\n\r\n");
			if (end < 0) return;
			const length = Number(/Content-Length:\s*(\d+)/i.exec(state.buffer.subarray(0, end).toString())?.[1]);
			if (state.buffer.length < end + 4 + length) return;
			const body = state.buffer.subarray(end + 4, end + 4 + length).toString("utf8");
			state.buffer = state.buffer.subarray(end + 4 + length);
			if (debug) process.stderr.write(`<- ${body}\n`);
			receive(state, JSON.parse(body));
		}
	});
	const lost = (why) => {
		if (state.phase === "gone") return;
		state.phase = "gone";
		for (const { refuse, timer } of state.pending.values()) clearTimeout(timer), refuse(new Failure("terminated", why));
		state.pending.clear();
		for (const waiter of state.waiters.splice(0)) waiter.refuse(new Failure("terminated", why));
	};
	stream.on("close", () => lost("the adapter closed the connection"));
	stream.on("error", (error) => lost(error.message));
	// An adapter that no longer reads cannot be asked to end either.
	if (input !== stream)
		input.on("error", (error) => {
			lost(`the adapter no longer reads: ${error.message}`);
			child?.kill();
		});
	return state;
}

function receive(state, message) {
	if (message.type === "response") {
		const waiting = state.pending.get(message.request_seq);
		if (!waiting) return;
		state.pending.delete(message.request_seq);
		clearTimeout(waiting.timer);
		// lldb-dap answers a launch that worked with success false; its events say what happened.
		if (message.success || waiting.command === "launch") waiting.done(message);
		else waiting.refuse(new Failure("adapter-error", `${waiting.command}: ${message.message ?? message.body?.error?.format ?? "refused"}`));
		return;
	}
	if (message.type === "request" && message.command === "runInTerminal") return;
	if (message.type !== "event") return;
	state.events.push(message);
	if (state.events.length > 200) state.events.shift();
	for (const waiter of [...state.waiters]) if (waiter.name === message.event && waiter.test(message)) state.waiters.splice(state.waiters.indexOf(waiter), 1), waiter.done(message);
	if (message.event === "output" && ["stdout", "stderr"].includes(message.body?.category)) {
		const text = String(message.body.output ?? "").replace(/\n$/, "");
		if (text) say(`OUT: ${text.length > 2000 ? `${text.slice(0, 2000)} [${text.length - 2000} more characters]` : text}`.replace(/\n/g, "\nOUT: "));
	} else if (message.event === "stopped") void stopped(state, message.body ?? {});
	else if (message.event === "continued") state.phase = "running";
	else if (message.event === "terminated" || message.event === "exited") {
		if (state.phase !== "ended" && state.phase !== "gone") say(`EXIT: ${message.event}${message.body?.exitCode === undefined ? "" : ` code=${message.body.exitCode}`}`);
		state.phase = "ended";
	}
}

async function stopped(state, { reason, threadId, description }) {
	state.phase = "stopped";
	let thread = threadId;
	// lldb-dap names thread 0 at the stop on entry.
	if (!thread) thread = (await state.request("threads").catch(() => undefined))?.body?.threads?.[0]?.id;
	state.thread = thread;
	const frame = thread === undefined ? undefined : (await state.request("stackTrace", { threadId: thread, startFrame: 0, levels: 1 }).catch(() => undefined))?.body?.stackFrames?.[0];
	state.frame = frame?.id;
	const place = frame ? ` ${frame.name} at ${frame.source?.path ?? frame.source?.name ?? "?"}:${frame.line}:${frame.column}` : "";
	say(`STOP: stopped reason=${reason ?? description ?? "unknown"} threadId=${thread ?? "?"}${place}`);
}

const live = () => (session && session.phase !== "gone" ? session : fail("no-session", "no debug session; launch or attach first"));
const stoppedThread = () => {
	const state = live();
	if (state.phase === "ended") fail("terminated", "the debuggee has ended");
	return state;
};
const sourceOf = (file) => ({ path: resolve(file) });
async function sync(state, file) {
	const lines = [...(breakpoints.get(file) ?? [])];
	const answer = await state.request("setBreakpoints", { source: sourceOf(file), breakpoints: lines.map((line) => ({ line })), lines });
	return answer.body?.breakpoints ?? [];
}
const adapterId = (adapter, rest) => {
	const name = basename(adapter).replace(/\.(m?js|exe)$/i, "");
	if (/^python/.test(name) && rest.includes("debugpy.adapter")) return "debugpy";
	return name === "dlv" ? "go" : name;
};

async function start(state, id, kind, args) {
	const init = await state.request("initialize", { clientID: "numaru-dap", clientName: "numaru", adapterID: id, linesStartAt1: true, columnsStartAt1: true, pathFormat: "path", supportsRunInTerminalRequest: false });
	state.capabilities = init.body ?? {};
	// debugpy sends initialized only after the launch request has come, so that answer is awaited last.
	const answer = state.request(kind, args);
	// When the adapter ends meanwhile, the event below is refused first; this refusal must not count as unhandled.
	answer.catch(() => {});
	await state.event("initialized");
	for (const file of breakpoints.keys()) await sync(state, file);
	if (state.capabilities.supportsConfigurationDoneRequest !== false) await state.request("configurationDone");
	const done = await answer;
	if (!done.success && !state.events.some((event) => ["process", "stopped", "thread"].includes(event.event))) fail("adapter-failed", `${kind}: ${done.message ?? "refused"}`);
	if (state.phase === "starting") state.phase = "running";
}

const commands = {
	async launch(words) {
		if (session && session.phase !== "gone" && session.phase !== "ended") fail("invalid-args", "a session is open; terminate it first");
		const [adapter, ...rest] = words;
		const cut = rest.indexOf("--");
		const [adapterArgs, [program, ...programArgs]] = cut < 0 ? [[], rest] : [rest.slice(0, cut), rest.slice(cut + 1)];
		if (!adapter || !program) fail("invalid-args", "launch <adapter> [adapter arguments... --] <program> [arguments...]");
		const script = /\.m?js$/.test(adapter);
		const child = spawn(script ? process.execPath : adapter, script ? [adapter, ...adapterArgs] : adapterArgs, { stdio: ["pipe", "pipe", "pipe"] });
		const failed = new Promise((_, refuse) => child.once("error", (error) => refuse(new Failure("adapter-failed", `${adapter}: ${error.message}`))));
		child.stderr.on("data", (chunk) => debug && process.stderr.write(chunk));
		session = open(child.stdout, child.stdin, child);
		const id = adapterId(adapter, adapterArgs);
		await Promise.race([failed, start(session, id, "launch", { program: resolve(program), args: programArgs, cwd: process.cwd(), stopOnEntry: false, console: "internalConsole", justMyCode: false })]);
		say(`launched ${program} with ${id}`);
	},
	async attach([address]) {
		const [, host, port] = /^(.+):(\d+)$/.exec(address ?? "") ?? [];
		if (!port) fail("invalid-args", "attach <host:port>");
		const socket = connect(Number(port), host);
		await new Promise((done, refuse) => socket.once("connect", done).once("error", (error) => refuse(new Failure("adapter-failed", `${address}: ${error.message}`))));
		session = open(socket, socket);
		await start(session, "attach", "attach", {});
		say(`attached to ${address}`);
	},
	async break([where], remove = false) {
		const [, file, line] = /^(.+):(\d+)$/.exec(where ?? "") ?? [];
		if (!line) fail("invalid-args", `${remove ? "rmbreak" : "break"} <file>:<line>`);
		const set = breakpoints.get(file) ?? new Set();
		if (remove) set.delete(Number(line));
		else set.add(Number(line));
		breakpoints.set(file, set);
		if (!session || session.phase === "gone" || session.phase === "starting") return say(`${remove ? "removed" : "pending"} ${file}:${line}`);
		const answer = await sync(session, file);
		if (remove) return say(`removed ${file}:${line}`);
		const mine = answer[[...set].indexOf(Number(line))];
		if (!mine?.verified) fail("unverified-breakpoint", `${file}:${line} is set but not verified${mine?.message ? `: ${mine.message}` : ""}`);
		say(`breakpoint ${file}:${mine.line ?? line} verified`);
	},
	rmbreak: (words) => commands.break(words, true),
	async stack([limit]) {
		const state = stoppedThread();
		const levels = Math.min(Number(limit) || 20, MAX_ROWS);
		const frames = (await state.request("stackTrace", { threadId: state.thread, startFrame: 0, levels })).body?.stackFrames ?? [];
		table(["#", "frame", "file", "line", "column"], frames.map((frame, index) => [index, frame.name, frame.source?.path ?? frame.source?.name ?? "", frame.line, frame.column]));
	},
	async scopes() {
		const state = stoppedThread();
		if (state.frame === undefined) fail("no-session", "no frame: the debuggee is not stopped");
		const scopes = (await state.request("scopes", { frameId: state.frame })).body?.scopes ?? [];
		table(["scope", "ref", "expensive"], scopes.map((scope) => [scope.name, scope.variablesReference, scope.expensive ? "yes" : "no"]));
	},
	async vars([ref]) {
		if (!/^\d+$/.test(ref ?? "")) fail("invalid-args", "vars <ref>, a variablesReference that scopes or vars printed");
		const variables = (await stoppedThread().request("variables", { variablesReference: Number(ref) })).body?.variables ?? [];
		table(["name", "value", "type", "ref"], variables.map((variable) => [variable.name, variable.value, variable.type ?? "", variable.variablesReference || ""]));
	},
	async eval(words) {
		if (words.length === 0) fail("invalid-args", "eval <expression>");
		const state = stoppedThread();
		const answer = await state.request("evaluate", { expression: words.join(" "), ...(state.frame === undefined ? {} : { frameId: state.frame }), context: "repl" });
		table(["result", "type", "ref"], [[answer.body?.result, answer.body?.type ?? "", answer.body?.variablesReference || ""]]);
	},
	async threads() {
		const threads = (await live().request("threads")).body?.threads ?? [];
		table(["id", "name"], threads.map((thread) => [thread.id, thread.name]));
	},
	async sessions() {
		say(session ? `session ${session.phase}${session.thread === undefined ? "" : ` threadId=${session.thread}`}` : "no session");
	},
	async terminate() {
		const state = live();
		if (state.capabilities?.supportsTerminateRequest) await state.request("terminate").catch(() => {});
		await state.request("disconnect", { terminateDebuggee: true }).catch(() => {});
		state.child?.kill();
		state.phase = "gone";
		say("terminated");
	},
	async quit() {
		if (session && session.phase !== "gone") await commands.terminate();
		process.exit(0);
	},
};
const motion = { continue: "continue", next: "next", step: "next", stepin: "stepIn", stepout: "stepOut", pause: "pause" };
for (const [word, request] of Object.entries(motion))
	commands[word] = async () => {
		const state = stoppedThread();
		const thread = state.thread ?? (await state.request("threads")).body?.threads?.[0]?.id;
		// The events of the end or of the next stop may come in one piece with the answer, so the state changes before it.
		const before = state.phase;
		if (request !== "pause") state.phase = "running";
		try {
			await state.request(request, { threadId: thread });
		} catch (error) {
			if (state.phase === "running") state.phase = before;
			throw error;
		}
		say(request === "pause" ? "pausing" : "running");
	};

const lines = createInterface({ input: process.stdin });
let queue = Promise.resolve();
lines.on("line", (line) => {
	const [word, ...words] = line.trim().split(/\s+/);
	if (!word) return;
	queue = queue.then(async () => {
		try {
			if (!Object.hasOwn(commands, word)) fail("invalid-args", `unknown command ${word}`);
			await commands[word](words);
		} catch (error) {
			say(`ERR: ${error instanceof Failure ? error.kind : "adapter-error"} ${error.message}`);
		}
	});
});
lines.on("close", () => void queue.then(() => commands.quit()));
