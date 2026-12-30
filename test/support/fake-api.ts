// An in-memory stand-in for the engine's layer API, for unit tests of one feature at a time.
// It keeps what a feature registered and lets a test call tools, run commands and fire hooks.
// Whether the real engine behaves the same is proven by scripts/e2e, not here.
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type {
	Api,
	Child,
	ChildOptions,
	ChildResult,
	Command,
	Context,
	Entry,
	FeatureModule,
	HookEvents,
	HookName,
	HookReturn,
	Job,
	JsonSchema,
	ModelRef,
	OpenedSession,
	RunState,
	Shared,
	Tool,
	ToolContext,
	ToolResult,
	WakeSignal,
} from "../../src/contract.ts";
import { schemaProblems } from "../../src/core/schema.ts";
import { setupFeatures } from "../../src/shared.ts";

type AnyHandler = (event: never, context: Context) => unknown;

/** How a test decides what a spawned child does: return the final text, throw to fail, or wait on the signal. */
export type ChildScript = (options: ChildOptions, signal: AbortSignal) => Promise<string> | string;

export interface FakeChild extends Child {
	options: ChildOptions;
	steered: string[];
}

export interface Fake {
	api: Api;
	shared: Shared;
	home: string;
	tools: Map<string, Tool>;
	commands: Map<string, Command>;
	flags: Map<string, boolean | string | undefined>;
	rpc: Map<string, (params: unknown, context: Context) => unknown>;
	emitted: { name: string; data: unknown }[];
	exposed: object | undefined;
	notes: { message: string; type: string }[];
	status: Map<string, string>;
	widgets: Map<string, readonly string[]>;
	sent: { kind: "user" | "message"; text: string; type?: string; display?: boolean; options?: unknown }[];
	entries: Entry[];
	children: FakeChild[];
	jobs: { title: string; job: Job }[];
	watches: { id: string; title: string; kind: "command" | "file"; spec: unknown; stopped: boolean }[];
	wakeSources: Map<string, (signal: WakeSignal, context: Context) => unknown>;
	opened: OpenedSession[];
	activeTools: string[];
	model: ModelRef | undefined;
	models: ModelRef[];
	answers: { select?: (title: string, options: readonly string[]) => string | undefined; confirm?: boolean; input?: string };
	hasUI: boolean;
	/** Whether a feature answers the permission question of a shell call right now. */
	approvesShell(): boolean;
	mode: Context["mode"];
	idle: boolean;
	/** Text in the editor of the user. */
	draft: string;
	sessionName: string | undefined;
	thinking: string;
	/** Messages the engine still holds back. */
	queue: { type: string; details: unknown }[];
	childScript: ChildScript;
	childLimit: number;
	context(): Context;
	/** Overrides stored settings of one feature section. */
	setSettings(feature: string, patch: Record<string, unknown>): void;
	call(name: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<ToolResult>;
	run(name: string, args?: string): Promise<void>;
	fire<Name extends HookName>(name: Name, event: Omit<HookEvents[Name], "type">): Promise<HookReturn<Name>[]>;
	wake(source: string, text: string, id?: string): Promise<unknown>;
	systemPrompt(base?: string): Promise<string>;
	dispose(): void;
}

export function text(result: ToolResult): string {
	return result.content.filter((part) => part.type === "text").map((part) => part.text).join("\n");
}

/** Builds the fake API and sets up the given features on it, exactly as the layer entry does. */
export function createFake(...given: (FeatureModule | { disabled: unknown[] })[]): Fake {
	const modules = given.filter((entry): entry is FeatureModule => "setup" in entry);
	const initial = given.find((entry): entry is { disabled: unknown[] } => !("setup" in entry));
	const home = realpathSync(mkdtempSync(join(tmpdir(), "numaru-test-")));
	const hooks = new Map<string, AnyHandler[]>();
	let counter = 0;
	let settingsDefaults: Record<string, unknown> = {};
	let settingsSchema: JsonSchema = {};
	const undeclared = new Set<string>();
	const settingsFile = join(home, ".numaru", "agent", "layer-data", "numaru", "settings.json");
	const settingsStored = (): Record<string, unknown> => (existsSync(settingsFile) ? JSON.parse(readFileSync(settingsFile, "utf8")) : {});
	const storeSettings = (value: Record<string, unknown>) => {
		mkdirSync(dirname(settingsFile), { recursive: true, mode: 0o700 });
		writeFileSync(settingsFile, JSON.stringify(value), { mode: 0o600 });
	};
	if (initial !== undefined) storeSettings({ disabled: initial.disabled });
	const changeListeners: ((session: OpenedSession) => void)[] = [];

	const fake = {
		home,
		tools: new Map(),
		commands: new Map(),
		flags: new Map(),
		rpc: new Map(),
		emitted: [],
		exposed: undefined,
		notes: [],
		status: new Map(),
		widgets: new Map(),
		sent: [],
		entries: [],
		children: [],
		jobs: [],
		watches: [],
		wakeSources: new Map(),
		opened: [],
		activeTools: [],
		model: { provider: "fake", id: "main" },
		models: [{ provider: "fake", id: "main" }],
		answers: {},
		hasUI: false,
		approvesShell: () => false,
		mode: "json",
		idle: true,
		draft: "",
		sessionName: undefined,
		thinking: "off",
		queue: [],
		childScript: (options: ChildOptions) => `done: ${options.prompt}`,
		childLimit: 4,
	} as unknown as Fake;

	const context = (signal?: AbortSignal): Context => ({
		mode: fake.mode,
		cwd: home,
		signal,
		ui: {
			get hasUI() {
				return fake.hasUI;
			},
			notify: (message, type = "info") => void fake.notes.push({ message, type }),
			setStatus: (key, value) => void (value === undefined ? fake.status.delete(key) : fake.status.set(key, value)),
			setWidget: (key, content) => {
				if (content === undefined) fake.widgets.delete(key);
				else fake.widgets.set(key, typeof content === "function" ? content(80) : content);
			},
			setTitle: () => {},
			editorText: () => fake.draft,
			select: async (title, options) => (fake.hasUI ? fake.answers.select?.(title, options) : undefined),
			confirm: async () => (fake.hasUI ? (fake.answers.confirm ?? false) : false),
			input: async () => (fake.hasUI ? fake.answers.input : undefined),
		},
		session: {
			id: () => "session-1",
			file: () => join(home, "session-1.jsonl"),
			cwd: () => home,
			name: () => fake.sessionName,
			setName: (name) => {
				fake.sessionName = name;
				void fake.fire("session_info_changed", { name });
			},
			isIdle: () => fake.idle,
			abort: () => {},
			compact: () => {},
			sendUserMessage: (value, options) => void fake.sent.push({ kind: "user", text: value, options }),
			sendMessage: (message, options) => void fake.sent.push({ kind: "message", text: message.text, type: message.type, ...(message.display === false ? { display: false } : {}), options }),
			queued: () => fake.queue,
			messages: () => [],
			entries: {
				append: (type, data) => {
					if (!/^[a-z0-9._:-]{1,64}$/.test(type)) throw new Error(`invalid entry type: ${type}`);
					fake.entries.push({ id: `e${++counter}`, type, data: structuredClone(data), timestamp: new Date().toISOString() });
				},
				list: (type) => fake.entries.filter((entry) => type === undefined || entry.type === type),
			},
			model: {
				current: () => fake.model,
				list: () => fake.models,
				set: async (model) => {
					if (!fake.models.some((known) => known.provider === model.provider && known.id === model.id)) {
						throw Object.assign(new Error(`model not found: ${model.provider}/${model.id}`), { code: "LAYER_MODEL_NOT_FOUND" });
					}
					fake.model = model;
				},
			},
			thinking: {
				current: () => fake.thinking,
				list: () => ["off", "low", "high"],
				set: (level) => {
					fake.thinking = level;
				},
			},
			activeTools: () => fake.activeTools,
			setActiveTools: (names) => {
				fake.activeTools = [...names];
			},
		},
	});
	fake.context = () => context();

	const running = () => fake.children.filter((child) => child.state() === "running").length;
	const startQueued: (() => void)[] = [];

	const spawn = (options: ChildOptions): FakeChild => {
		if (options.model !== undefined && !fake.models.some((m) => m.provider === options.model?.provider && m.id === options.model?.id)) {
			throw Object.assign(new Error(`model not found: ${options.model.provider}/${options.model.id}`), { code: "LAYER_MODEL_NOT_FOUND" });
		}
		const id = `child-${++counter}`;
		const controller = new AbortController();
		let state: RunState = "queued";
		let output = "";
		const listeners = new Set<(value: string) => void>();
		const { promise, resolve } = Promise.withResolvers<ChildResult>();
		const finish = (final: ChildResult["state"], value: string, error: string | undefined) => {
			if (state !== "running" && state !== "queued") return;
			state = final;
			output = value;
			for (const listener of listeners) listener(value);
			resolve({ id, state: final, text: value, error, model: options.model ?? fake.model });
			startQueued.shift()?.();
		};
		const start = () => {
			if (state !== "queued") return;
			state = "running";
			Promise.resolve()
				.then(() => fake.childScript(options, controller.signal))
				.then(
					(value) => finish(controller.signal.aborted ? "cancelled" : "completed", value, undefined),
					(error: unknown) => finish(controller.signal.aborted ? "cancelled" : "failed", "", String(error instanceof Error ? error.message : error)),
				);
		};
		const child: FakeChild = {
			id,
			options,
			steered: [],
			state: () => state,
			steer: (value) => void child.steered.push(value),
			cancel: () => {
				controller.abort();
				if (state === "queued") finish("cancelled", "", undefined);
			},
			onOutput: (listener) => {
				listeners.add(listener);
				return () => listeners.delete(listener);
			},
			output: () => output,
			result: () => promise,
		};
		fake.children.push(child);
		if (running() < fake.childLimit) start();
		else startQueued.push(start);
		return child;
	};

	const api: Api = {
		engine: { apiVersion: "1.4.0", version: "0.1.0", displayName: "numaru", capabilities: [{ name: "children", version: "1.0.0" }] },
		layer: { name: "numaru", version: "0.1.0", level: 1, dir: home, product: { command: "nmr", displayName: "numaru", configDir: ".numaru" } },
		registerTool: (tool) => {
			if (fake.tools.has(tool.name)) throw Object.assign(new Error(`tool ${tool.name} is taken`), { code: "LAYER_CONFLICT" });
			fake.tools.set(tool.name, tool);
		},
		registerCommand: (name, command) => {
			if (fake.commands.has(name)) throw Object.assign(new Error(`command ${name} is taken`), { code: "LAYER_CONFLICT" });
			fake.commands.set(name, command);
		},
		registerFlag: (name, flag) => void fake.flags.set(name, flag.default),
		getFlag: (name) => fake.flags.get(name),
		registerRpc: (method, handler) => void fake.rpc.set(method, handler),
		on: (event, handler) => {
			const list = hooks.get(event) ?? [];
			list.push(handler as AnyHandler);
			hooks.set(event, list);
			return () => void list.splice(list.indexOf(handler as AnyHandler), 1);
		},
		approveShell: (when) => {
			const before = fake.approvesShell;
			fake.approvesShell = () => before() || when();
		},
		emit: (name, data) => void fake.emitted.push({ name, data }),
		expose: (value) => {
			fake.exposed = value;
		},
		context: () => context(),
		settings: {
			define: (schema, defaults) => {
				settingsSchema = schema;
				settingsDefaults = defaults;
			},
			get: () => {
				const refuse = () => Object.assign(new Error(`${settingsFile}: invalid stored settings`), { code: "LAYER_SETTINGS_INVALID" });
				let values: Record<string, unknown>;
				try {
					values = { ...settingsDefaults, ...settingsStored() };
				} catch {
					throw refuse();
				}
				const declared = Object.fromEntries(Object.entries(values).filter(([name]) => !undeclared.has(name)));
				if (schemaProblems(declared, settingsSchema).length > 0) throw refuse();
				return values;
			},
			set: (patch) => {
				storeSettings({ ...settingsStored(), ...patch });
			},
			path: () => settingsFile,
			stateDir: () => join(home, ".numaru", "agent", "layer-data", "numaru", "state"),
		},
		children: {
			spawn,
			get: (id) => fake.children.find((child) => child.id === id),
			list: () => fake.children.map((child) => ({ id: child.id, title: child.options.title ?? "", state: child.state() })),
			limit: () => fake.childLimit,
		},
		jobs: {
			start: (spec) => {
				const id = `job-${++counter}`;
				const controller = new AbortController();
				let state: RunState = "running";
				const result = spec.run(controller.signal).then(
					(value) => {
						state = controller.signal.aborted ? "cancelled" : "completed";
						if (state === "completed" && spec.deliver !== false) fake.sent.push({ kind: "message", text: value, type: "job", options: { id } });
						return { id, state: state as "completed" | "cancelled", text: value };
					},
					(error: unknown) => {
						state = controller.signal.aborted ? "cancelled" : "failed";
						return { id, state: state as "failed" | "cancelled", text: String(error instanceof Error ? error.message : error) };
					},
				);
				const job: Job = { id, state: () => state, cancel: () => controller.abort(), result: () => result };
				fake.jobs.push({ title: spec.title, job });
				return job;
			},
			get: (id) => fake.jobs.find((entry) => entry.job.id === id)?.job,
			list: () => fake.jobs.map((entry) => ({ id: entry.job.id, title: entry.title, state: entry.job.state(), text: undefined })),
		},
		wake: {
			registerSource: (source, handler) => void fake.wakeSources.set(source, handler),
			sources: () => [...fake.wakeSources.keys()],
		},
		watch: {
			command: (spec) => {
				const entry = { id: `watch-${++counter}`, title: spec.title, kind: "command" as const, spec, stopped: false };
				fake.watches.push(entry);
				return { id: entry.id, stop: () => void (entry.stopped = true) };
			},
			file: (spec) => {
				const entry = { id: `watch-${++counter}`, title: spec.title, kind: "file" as const, spec, stopped: false };
				fake.watches.push(entry);
				return { id: entry.id, stop: () => void (entry.stopped = true) };
			},
			list: () => fake.watches.filter((entry) => !entry.stopped).map(({ id, title, kind }) => ({ id, title, kind })),
		},
		sessions: {
			open: async (spec) => {
				if (fake.opened.some((session) => session.name === spec.name)) throw new Error(`session ${spec.name} exists`);
				const session: OpenedSession = {
					name: spec.name,
					pid: 4242,
					sessionId: `opened-${++counter}`,
					cwd: spec.cwd,
					model: spec.model,
					state: "working",
					result: undefined,
					history: [{ state: "working", at: new Date().toISOString() }],
				};
				fake.opened.push(session);
				return session;
			},
			list: () => fake.opened,
			get: (name) => fake.opened.find((session) => session.name === name),
			sync: () => fake.opened,
			claimDone: (result) => void fake.emitted.push({ name: "claim_done", data: result }),
			onChange: (listener) => {
				changeListeners.push(listener);
				return () => void changeListeners.splice(changeListeners.indexOf(listener), 1);
			},
		},
		diagnostics: () => [],
	};
	fake.api = api;
	fake.setSettings = (feature, patch) => {
		if (!modules.some((module) => module.name === feature)) undeclared.add(feature);
		const stored = settingsStored();
		const current = stored[feature];
		storeSettings({ ...stored, [feature]: { ...(typeof current === "object" && current !== null ? current : {}), ...patch } });
	};
	fake.shared = setupFeatures(api, modules);

	fake.call = async (name, args, signal) => {
		const tool = fake.tools.get(name);
		if (tool === undefined) throw new Error(`no tool ${name}`);
		const toolContext: ToolContext = { ...context(signal), toolCallId: `call-${++counter}`, update: () => {} };
		return tool.execute(args, toolContext);
	};
	fake.run = async (name, args = "") => {
		const command = fake.commands.get(name);
		if (command === undefined) throw new Error(`no command ${name}`);
		await command.run(args, context());
	};
	fake.fire = async (name, event) => {
		const results = [];
		for (const handler of hooks.get(name) ?? []) {
			results.push(await (handler as (event: unknown, context: Context) => unknown)({ type: name, ...event }, context()));
		}
		return results as never;
	};
	fake.wake = async (source, value, id = `sig-${++counter}`) => {
		const handler = fake.wakeSources.get(source);
		if (handler === undefined) throw new Error(`no wake source ${source}`);
		return handler({ id, source, text: value, receivedAt: new Date().toISOString() }, context());
	};
	fake.systemPrompt = async (base = "BASE") => {
		const results = await fake.fire("before_agent_start", { systemPrompt: base });
		return results.findLast((result) => result?.systemPrompt !== undefined)?.systemPrompt ?? base;
	};
	fake.dispose = () => rmSync(home, { recursive: true, force: true });
	return fake;
}
