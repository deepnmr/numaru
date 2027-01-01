// The part of the engine's layer API (version 1.5) that numaru uses, written as structural types.
// numaru imports nothing from the engine: the engine hands the real object to `setup`.
// scripts/e2e proves on the real engine that these shapes match.

export interface ModelRef {
	provider: string;
	id: string;
}

export type RunState = "queued" | "running" | "completed" | "failed" | "cancelled" | "interrupted";
export type FinalState = Exclude<RunState, "queued" | "running">;

export interface TextPart {
	type: "text";
	text: string;
}

export interface ImagePart {
	type: "image";
	/** Base64 of the image bytes. */
	data: string;
	mimeType: string;
	/** Never set: lets code read `part.text` on a content part without narrowing first. */
	text?: undefined;
}

export interface ToolResult {
	content: (TextPart | ImagePart)[];
	details?: unknown;
	isError?: boolean;
}

export type JsonSchema = Readonly<Record<string, unknown>>;

export interface Ui {
	hasUI: boolean;
	notify(message: string, type?: "info" | "warning" | "error"): void;
	setStatus(key: string, text: string | undefined): void;
	setWidget(
		key: string,
		content: readonly string[] | ((width: number) => string[]) | undefined,
		options?: { placement?: "aboveEditor" | "belowEditor" },
	): void;
	setTitle(title: string): void;
	/** What the user has typed and not sent yet. Empty without a terminal. */
	editorText(): string;
	select(title: string, options: readonly string[]): Promise<string | undefined>;
	confirm(title: string, message: string): Promise<boolean>;
	input(title: string, placeholder?: string): Promise<string | undefined>;
}

export interface Entry {
	id: string;
	type: string;
	data: unknown;
	timestamp: string;
}

export interface BranchMessage {
	role: "user" | "assistant" | "toolResult" | "custom";
	text: string;
	model: ModelRef | undefined;
}

export interface Session {
	id(): string | undefined;
	file(): string | undefined;
	cwd(): string;
	name(): string | undefined;
	/** Throws for an empty name. */
	setName(name: string): void;
	isIdle(): boolean;
	abort(): void;
	compact(): void;
	sendUserMessage(text: string, options?: { deliverAs?: "steer" | "followUp" }): void;
	sendMessage(
		message: { type: string; text: string; details?: unknown; display?: boolean },
		options?: { triggerTurn?: boolean; deliverAs?: "steer" | "followUp" | "nextTurn" },
	): void;
	/** Messages of this layer that were handed over and are not part of the conversation yet. */
	queued(): { type: string; details: unknown }[];
	messages(): BranchMessage[];
	entries: {
		append(type: string, data: unknown): void;
		list(type?: string): Entry[];
	};
	model: {
		current(): ModelRef | undefined;
		list(): ModelRef[];
		set(model: ModelRef): Promise<void>;
	};
	thinking: {
		current(): string;
		/** Levels the present model supports. */
		list(): string[];
		/** Throws and changes nothing when the model does not support the level. */
		set(level: string): void;
	};
	activeTools(): string[];
	setActiveTools(names: readonly string[]): void;
}

export type Mode = "tui" | "rpc" | "json" | "print";

export interface Context {
	mode: Mode;
	cwd: string;
	ui: Ui;
	session: Session;
	signal: AbortSignal | undefined;
}

export interface ToolContext extends Context {
	toolCallId: string;
	update(text: string): void;
}

export interface Tool {
	name: string;
	label?: string;
	description: string;
	parameters: JsonSchema;
	promptSnippet?: string;
	/** `deferred`: not part of a request until the model finds the tool with `tool_search`. */
	exposure?: "direct" | "deferred";
	/** More words the tool is found by. The model does not see them. */
	searchText?: string;
	execute(args: Record<string, unknown>, context: ToolContext): Promise<ToolResult>;
}

export interface Command {
	description?: string;
	run(args: string, context: Context): Promise<void> | void;
}

export type Flag =
	| { type: "boolean"; description?: string; default?: boolean }
	| { type: "string"; description?: string; default?: string };

export interface ChildOptions {
	prompt: string;
	model?: ModelRef;
	tools?: readonly string[];
	cwd?: string;
	instructions?: string;
	title?: string;
}

export interface ChildResult {
	id: string;
	state: FinalState;
	text: string;
	error: string | undefined;
	model: ModelRef | undefined;
}

export interface Child {
	id: string;
	state(): RunState;
	steer(text: string): void;
	cancel(): void;
	onOutput(listener: (text: string) => void): () => void;
	output(): string;
	result(): Promise<ChildResult>;
}

export interface Job {
	id: string;
	state(): RunState;
	cancel(): void;
	result(): Promise<{ id: string; state: FinalState; text: string }>;
}

export interface WakeSignal {
	id: string;
	source: string;
	text: string;
	receivedAt: string;
}

export interface WatchHandle {
	id: string;
	stop(): void;
}

export type OpenedState = "working" | "done-claimed" | "closed" | "failed" | "lost";

export interface OpenedSession {
	name: string;
	pid: number | undefined;
	sessionId: string | undefined;
	cwd: string;
	model: ModelRef | undefined;
	state: OpenedState;
	result: string | undefined;
	history: readonly { state: OpenedState; at: string }[];
}

export interface Diagnostic {
	code: string;
	message: string;
}

/** Token counts and cost of one answer. Prompt tokens read from the cache are not part of `input`. */
export interface Usage {
	input: number;
	output: number;
	cacheRead?: number;
	cacheWrite?: number;
	totalTokens?: number;
	cost?: { total: number };
}

/** Results the hooks numaru uses may return. Every field is optional; returning nothing changes nothing. */
export interface HookResults {
	before_agent_start: {
		systemPrompt?: string;
		/** Goes to the model with this turn's request. */
		message?: { customType: string; content: string; display: boolean };
	};
	tool_call: { block?: boolean; reason?: string };
	resources_discover: { skillPaths?: string[]; promptPaths?: string[] };
	tool_result: { content?: TextPart[]; isError?: boolean };
	agent_before_settle: { continue?: boolean; entries?: unknown[] };
	input: { action?: "continue" | "handled" | "transform"; text?: string };
}

export interface HookEvents {
	message_start: { type: "message_start"; message: { role: string; customType?: string; details?: unknown } };
	message_end: { type: "message_end"; message: { role: string; content?: unknown; usage?: Usage; timestamp?: number } };
	session_info_changed: { type: "session_info_changed"; name: string | undefined };
	session_before_compact: { type: "session_before_compact" };
	session_compact_failed: { type: "session_compact_failed" };
	session_start: { type: "session_start"; reason: "startup" | "reload" | "new" | "resume" | "fork" };
	session_shutdown: { type: "session_shutdown"; reason?: "quit" | "reload" | "new" | "resume" | "fork" };
	resources_discover: { type: "resources_discover"; cwd: string; reason: "startup" | "reload" };
	before_agent_start: { type: "before_agent_start"; prompt?: string; systemPrompt: string };
	tool_execution_start: { type: "tool_execution_start"; toolCallId: string; toolName: string; args: unknown };
	tool_execution_end: { type: "tool_execution_end"; toolCallId: string; toolName: string; result: unknown; isError: boolean };
	session_compact: { type: "session_compact" };
	/** The person moved to another branch of the conversation with /tree. */
	session_tree: { type: "session_tree"; newLeafId?: string | null; oldLeafId?: string | null };
	tool_call: { type: "tool_call"; toolName: string; toolCallId: string; input: Record<string, unknown> };
	tool_result: { type: "tool_result"; toolName: string; toolCallId: string; input?: unknown; content: TextPart[]; isError: boolean };
	agent_before_settle: { type: "agent_before_settle"; continue: boolean; outcome?: string; entries?: unknown[] };
	agent_start: { type: "agent_start" };
	agent_end: { type: "agent_end"; messages?: readonly unknown[] };
	ui_prompt_start: { type: "ui_prompt_start" };
	ui_prompt_end: { type: "ui_prompt_end" };
	agent_settled: { type: "agent_settled"; aborted: boolean };
	turn_start: { type: "turn_start" };
	turn_end: { type: "turn_end" };
	model_fallback: { type: "model_fallback"; from: ModelRef; to: ModelRef; reason: string; message: string };
	input: { type: "input"; text: string; source?: string; streamingBehavior?: "steer" | "followUp" };
}

export type HookName = keyof HookEvents;
export type HookReturn<Name extends HookName> = Name extends keyof HookResults ? HookResults[Name] | undefined : undefined;

export interface Api {
	engine: {
		apiVersion: string;
		version: string;
		displayName: string;
		capabilities: readonly { name: string; version: string }[];
	};
	layer: {
		name: string;
		version: string;
		level: number;
		dir: string;
		product: { command: string; displayName: string; configDir: string } | undefined;
	};
	registerTool(tool: Tool, options?: { override?: boolean }): void;
	registerCommand(name: string, command: Command, options?: { override?: boolean }): void;
	registerFlag(name: string, flag: Flag, options?: { override?: boolean }): void;
	getFlag(name: string): boolean | string | undefined;
	registerRpc(method: string, handler: (params: unknown, context: Context) => Promise<unknown> | unknown): void;
	on<Name extends HookName>(
		event: Name,
		// A handler that returns nothing is the common case.
		handler: (event: HookEvents[Name], context: Context) => Promise<HookReturn<Name> | void> | HookReturn<Name> | void,
	): () => void;
	/** Answers yes for shell calls the permission rules would ask about, while `when` returns true. Never for denied ones. */
	approveShell(when: () => boolean): void;
	emit(name: string, data: unknown): void;
	expose(api: object): void;
	context(): Context;
	settings: {
		define(schema: JsonSchema, defaults: Record<string, unknown>): void;
		get(): Record<string, unknown>;
		set(patch: Record<string, unknown>): void;
		path(): string;
		stateDir(): string;
	};
	children: {
		spawn(options: ChildOptions): Child;
		get(id: string): Child | undefined;
		list(): { id: string; title: string; state: RunState }[];
		limit(): number;
	};
	jobs: {
		start(spec: { title: string; run(signal: AbortSignal): Promise<string>; deliver?: boolean }): Job;
		get(id: string): Job | undefined;
		list(): { id: string; title: string; state: RunState; text: string | undefined }[];
	};
	wake: {
		registerSource(
			source: string,
			handler: (signal: WakeSignal, context: Context) => Promise<string | null | undefined> | string | null | undefined,
		): void;
		sources(): string[];
	};
	watch: {
		command(spec: { title: string; command: string; args?: readonly string[]; pattern: string; cwd?: string }): WatchHandle;
		file(spec: { title: string; path: string; event: "create" | "modify" }): WatchHandle;
		list(): { id: string; title: string; kind: "command" | "file" }[];
	};
	sessions: {
		open(spec: { name: string; cwd: string; prompt: string; model?: ModelRef }): Promise<OpenedSession>;
		list(): OpenedSession[];
		get(name: string): OpenedSession | undefined;
		sync(): OpenedSession[];
		claimDone(result: string): void;
		onChange(listener: (session: OpenedSession) => void): () => void;
	};
	diagnostics(): Diagnostic[];
}

/** Sets up one feature of numaru: registers its tools, commands and hooks on the API. */
export type Feature = (api: Api, shared: Shared) => void;

/** One feature with its name and its own section of the layer settings. */
export interface FeatureModule {
	/** Short lower-case name. Also the key of the feature's settings section. */
	name: string;
	settings?: { schema: JsonSchema; defaults: Record<string, unknown> };
	setup: Feature;
}

/** What features share: prompt sections, and the service registry that becomes the published API. */
export interface Shared {
	/** Adds a section to the system prompt. `render` runs before each turn; returning "" leaves the section out. */
	promptSection(name: string, render: (context: Context, prompt?: string) => string): void;
	/** Publishes a service for other features and for layers above numaru. */
	provide<T extends object>(name: string, service: T): void;
	/** Throws when no feature provides the service. A feature that can work without it checks `hasService` first. */
	service<T extends object>(name: string): T;
	/** False when the feature that provides the service is turned off or not set up yet. */
	hasService(name: string): boolean;
	/** The settings section of a feature: its defaults overlaid with the stored values. */
	settings<T extends object>(feature: string): T;
	/** Folder of numaru's own config: `<home>/<configDir>`. */
	configRoot(): string;
	/** Agent folder of the engine: `<configRoot>/agent`, or the config folder itself when it was moved. */
	agentDir(): string;
}

export function textResult(text: string, details?: unknown, isError = false): ToolResult {
	const result: ToolResult = { content: [{ type: "text", text }] };
	if (details !== undefined) result.details = details;
	if (isError) result.isError = true;
	return result;
}
