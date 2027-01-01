// The services numaru's features offer each other and, through `api.use("numaru")`, the layers above.
// A feature provides its service with `shared.provide(<name>, service)` during setup.
import type { ChildResult, ModelRef, OpenedSession } from "./contract.ts";

/** Why a model could not answer. Only these reasons move a request on to the next model. */
export type BlockReason = "server_error" | "rate_limit" | "auth" | "connection" | "model_not_found" | "context_too_small";

/** A model of a list, with the thinking level written behind it. */
export interface ChainModel extends ModelRef {
	level?: string;
}

/** Service name: "models". */
export interface ModelsService {
	/** Model list of a category, in the order to try. Unknown category: the list of `default`. Empty when nothing is configured. */
	chain(category: string): ChainModel[];
	/** Names of the configured categories. */
	categories(): string[];
	/**
	 * The reason when an error text of a failed child means "this model is blocked", else undefined.
	 * `untouched`: the child had neither written nor called a tool, so a request too large for the model counts too.
	 */
	blockReason(error: string, untouched?: boolean): BlockReason | undefined;
	/** True when the error means that no other model of the same provider can answer either. */
	signedOut(error: string, model: ModelRef): boolean;
	/** The pattern of `models.exclude` that keeps this model out, or undefined. */
	excluded(model: ModelRef): string | undefined;
	/** Whose usage limit the error names; undefined when it names none. */
	limitScope(error: string, model: ModelRef): LimitScope | undefined;
	/** True when a result answered by another model than the requested one must count as a failure. */
	strict(): boolean;
	/** Entries that are not provider/model and, when the known models are given, those not among them. */
	problems(known?: readonly ModelRef[]): { key: string; message: string }[];
}

export interface TodoItem {
	id: string;
	text: string;
	phase: string;
	state: "open" | "doing" | "done" | "dropped";
}

/** Service name: "ulwRun". How far the ulw-loop run of the session is. */
export interface UlwRunService {
	current(): { goals: number; complete: number; open: number; working?: string; runnable: boolean } | undefined;
}

/** Service name: "claims". Claims of the session that no check supports, judged anew on each call, the latest twenty. */
export interface ClaimsService {
	flagged(): { claim: { kind: string; sentence: string }; status: string; reason?: string }[];
}

/** Service name: "todo". */
export interface TodoService {
	list(): TodoItem[];
	/** Items that are neither done nor dropped. */
	open(): TodoItem[];
	/** Replaces the list. Each phase holds item texts. */
	init(phases: readonly { phase: string; items: readonly string[] }[]): TodoItem[];
	append(items: readonly string[], phase?: string): TodoItem[];
	/** Sets the state of the item with this id or exact text. Throws when it does not exist. */
	set(idOrText: string, state: TodoItem["state"]): TodoItem;
}

export interface Goal {
	objective: string;
	state: "active" | "complete" | "blocked";
	reason: string | undefined;
	createdAt: string;
}

/** Service name: "goal". */
export interface GoalService {
	current(): Goal | undefined;
	/** Throws when a goal is already active. */
	set(objective: string): Goal;
	/** `blocked` needs a reason. `complete` throws while todo items are open. */
	update(state: "complete" | "blocked", reason?: string): Goal;
	/** Whether going on by itself is paused, and how many turns it started since the last input. */
	progress(): { paused: boolean; automaticTurns: number };
}

export interface TaskRequest {
	prompt: string;
	/** Name of an agent definition. Default: the general worker. */
	agent?: string;
	/** Model category. Default: the agent's own category. */
	category?: string;
	title?: string;
	/** Run in a new git worktree of the session's repository. */
	isolated?: boolean;
}

export interface TaskAttempt {
	model: ModelRef;
	/** Undefined for the attempt that answered. */
	reason: BlockReason | "unavailable" | undefined;
	error: string | undefined;
	/** When the limit ends, in the words of the provider. */
	resets?: string;
	/** Whose limit was reached. */
	limit?: LimitScope;
}
export type LimitScope = "model" | "account" | "unclear";

export interface TaskOutcome {
	id: string;
	title: string;
	state: ChildResult["state"];
	text: string;
	error: string | undefined;
	/** First model of the chain. */
	requested: ModelRef | undefined;
	/** Model that produced the text. */
	answered: ModelRef | undefined;
	fallback: boolean;
	attempts: TaskAttempt[];
	/** Every model of the chain was tried and none could answer. */
	kind?: "model_chain_exhausted";
	worktree: { path: string; branch: string } | undefined;
}

/** Service name: "delegate". */
export interface DelegateService {
	/** Runs the requests with at most the configured number at once. Outcomes come back in request order. */
	run(requests: readonly TaskRequest[], signal?: AbortSignal): Promise<TaskOutcome[]>;
	/** Starts one request in the background and returns its id at once. The session is woken once when it ends. */
	start(request: TaskRequest): string;
	status(id: string): { id: string; title: string; state: TaskOutcome["state"] | "queued" | "running"; text: string } | undefined;
	cancel(id: string): boolean;
	send(id: string, text: string): boolean;
	/** Number of background tasks that are queued or running. */
	pending(): number;
	/** An agent definition that this session may use. */
	agent(name: string): { name: string; category: string; tools: string[]; readOnly: boolean; instructions: string } | undefined;
	agentNames(): string[];
}

export interface WorkerRequest {
	/** Who asked for it, for example `graph:<run>:<node>` or `team:<run>:<member>`. */
	owner: string;
	title: string;
	prompt: string;
	agent?: string;
	category?: string;
	/** This model instead of those of the category. */
	model?: ModelRef;
	cwd?: string;
	/** Tools of its own that the worker process registers. */
	tools?: readonly string[];
	env?: Readonly<Record<string, string>>;
	/** Keep the process when a turn is finished. */
	stays?: boolean;
}

export interface WorkerRecord {
	id: string;
	owner: string;
	/** The session it works for. Records of older versions do not say. */
	session?: string | undefined;
	/** Process that carries it, with its mark. Undefined when it was put to rest. */
	holder?: number | undefined;
	holderMark?: string | undefined;
	/** Its process ended in the middle of the work; the same work may be started again. */
	failure?: "process_ended" | undefined;
	title: string;
	state: "queued" | "running" | "completed" | "failed" | "cancelled";
	/** Last answer. */
	text: string;
	error: string | undefined;
	prompt: string;
	cwd: string;
	agent: string | undefined;
	category: string;
	model: ChainModel | undefined;
	/** Model that produced the last answer. */
	answered: ModelRef | undefined;
	tools: string[];
	env: Readonly<Record<string, string>>;
	stays: boolean;
	/** Counts how often the worker was set to work. */
	epoch: number;
	turns: number;
	toolCalls: number;
	createdAt: string;
	updatedAt: string;
	startedAt?: string;
	lastActivityAt?: string;
	/** What it does right now: a tool name or the start of its last words. */
	activity?: string | undefined;
	sessionFile?: string | undefined;
	sessionId?: string | undefined;
}

export interface WorkerChange {
	kind: "state" | "activity";
	worker: WorkerRecord;
}

/** Service name: "workers". Helpers in processes of their own, with a saved session each. */
export interface WorkersService {
	/** Puts a worker in line. Throws when the agent, the model or the folder cannot be used. */
	start(request: WorkerRequest): WorkerRecord;
	/** Undefined also for a worker of another session. */
	get(id: string): WorkerRecord | undefined;
	/** Makes a worker of another session one of this session, because the work it belongs to has moved here. */
	claim(id: string): void;
	/** Steers a running worker, or continues a finished one with its conversation. Throws when neither is possible. */
	send(id: string, text: string): "steer" | "revive" | "queued";
	/** False when it is not at work, or when another process carries it and only that one can stop it. */
	cancel(id: string, reason?: string): boolean;
	/** Ends the process for good. */
	release(id: string): void;
	/** Takes up a worker whose process was cut off. `never_started`: there is nothing to continue, start a new one. */
	resume(id: string): "running" | "ended" | "never_started";
	/** Gives a finished worker its process back without saying anything. False when there is no session to open. */
	reopen(id: string): boolean;
	/** Stops the processes of an owner prefix and leaves the records as they are, for `resume`. */
	suspend(owner: string): void;
	onChange(listener: (change: WorkerChange) => void): () => void;
}

/** Service name: "team". */
export interface TeamService {
	/** Sends a message or a shutdown step to a member. Undefined when this session leads no team. */
	send(to: string, message: unknown, options: { teamRunId?: string; summary?: string }): Promise<{ text: string; details: unknown; failed: boolean } | undefined>;
}

export interface MemoryNote {
	name: string;
	description: string;
	scope: "global" | "project";
	path: string;
	updatedAt: string;
}

/** Service name: "memory". */
export interface MemoryService {
	save(note: { name: string; description: string; body: string; scope?: "global" | "project" }): MemoryNote;
	read(name: string): { note: MemoryNote; body: string } | undefined;
	list(): MemoryNote[];
	/** Notes ranked by how many query words they hold; best first. */
	search(query: string, limit?: number): { note: MemoryNote; score: number; excerpt: string }[];
	remove(name: string): boolean;
	/** Notes and every other file the agent may look up: collected facts, people, reference. `read` takes their names too. */
	documents?(): { name: string; description: string; body: string }[];
}

/** Service name: "reflection". */
export interface ReflectionService {
	/** Books a background reflection as `/reflect` does and says what became of it. */
	request(args: string): string;
}

/** Service name: "memoryHealth". Findings about the memory of this session for `/doctor`. */
export interface MemoryHealthService {
	checks(): { name: string; status: "OK" | "WARN" | "FAIL"; message: string }[];
}

export interface MemoryState {
	/** Name of the memory this session writes to. */
	identity: string;
	/** Reflections that failed in a row. */
	streak: number;
	/** Since when automatic reflection is paused, and when it is tried again. */
	parkedAt: string | undefined;
	nextProbeAt: string | undefined;
	failure: string | undefined;
	/** Batches that wait for fact extraction. */
	factsQueued: number;
}

/** Service name: "memoryState". Undefined while the project has no memory. */
export interface MemoryStateService {
	current(): MemoryState | undefined;
}

export interface KibitzerState {
	/** Of this process. */
	wakes: number;
	lastWakeAt: string | undefined;
	lastFailed: boolean;
	/** Notes brought up in this session, and those that wait for the next request. */
	surfaced: number;
	waiting: number;
}

/** Service name: "kibitzerState". */
export interface KibitzerStateService {
	current(): KibitzerState;
}

/** Service name: "guard". */
export interface GuardService {
	/**
	 * Judges a shell command by the engine's `bash` permission rules.
	 * `allow` only when an allow rule provably covers the whole command; unparseable syntax gets the strictest verdict.
	 */
	shellVerdict(command: string): { action: "allow" | "ask" | "deny"; reason: string };
	/** Masks private keys and token-shaped strings. Returns the masked text and how many were masked. */
	redact(text: string): { text: string; masked: number };
	/** True when the text holds something `redact` would mask. */
	holdsSecret(text: string): boolean;
}

/** Service name: "ulw". */
export interface UlwService {
	/** Notes that the session already holds the ultrawork rules. */
	arm(): void;
	/** What goes with a command whose procedure is sent in the same message: the mode it settles and the skills it runs on. */
	companions(command: string): string[];
	/** True when this feature starts the next turn itself; other features then stay silent. */
	continues(): boolean;
}

/** Service name: "waiting". Features that have work in flight register a counter here. */
export interface WaitingService {
	/** Registers a counter of things the session is waiting for (running tasks, commands, watches). */
	register(name: string, count: () => number): void;
	/** Sum of all counters, and the counters that are not zero. */
	pending(): { total: number; by: Record<string, number> };
}

/** Service name: "features". Which features are set up in this process. */
export interface FeaturesService {
	active(): string[];
	/** Features turned off by the `disabled` setting. */
	off(): string[];
	/** Entries of `disabled` that name no feature, or one that cannot be turned off. */
	problems(): { key: string; message: string }[];
}

/** Service name: "sessions". */
export interface SessionsService {
	/** Opens another `nmr` process. The parent is woken once when it claims done, closes, fails or is lost. */
	open(spec: { name: string; cwd: string; prompt: string; model?: ModelRef }): Promise<OpenedSession>;
	list(): OpenedSession[];
	result(name: string): string | undefined;
}

export type ThreadOutcome<T> = ({ kind: "ok" } & T) | { kind: "error"; error: { code: string; message: string; next_action: string; details?: Record<string, unknown> } };
/** The person behind a chat message, as the connecting program vouches for them. */
export interface ThreadAuthor {
	platform_user_id: string;
	display: string;
	user_id?: string;
}
interface ThreadScope {
	/** Sessions of every workspace instead of only the present one. */
	all_scope?: boolean | undefined;
}
interface ThreadKey {
	/** A repeated call with the same key gets the first result. */
	idempotency_key?: string | undefined;
}

/**
 * Service name: "threads". The user's other sessions, and chats bound to a session. Nothing is thrown for a refusal:
 * every call answers with data. The fields are those of `nmr thread ... --json`.
 */
export interface ThreadsService {
	/** Without `state` every session but archived ones. `children_of`: only those that session opened, in every workspace. */
	list(
		input?: ThreadScope & { query?: string | undefined; state?: readonly string[] | undefined; limit?: number | undefined; children_of?: string | undefined },
	): Promise<ThreadOutcome<{ threads: object[]; rows_omitted?: number }>>;
	/**
	 * The latest part of a conversation, or what lies after or before a cursor. `seq` only orders the items. `truncated`:
	 * there is more in the direction of reading. `next_cursor` leads to what comes later, also when nothing has come yet.
	 */
	/** `signal` ends a wait early; the wait then says cancelled. */
	read(
		input: ThreadScope & {
			thread: string;
			max_bytes?: number | undefined;
			cursor?: string | undefined;
			limit?: number | undefined;
			from_start?: boolean | undefined;
			/** Waits up to this long, at most ten minutes, until the session has finished its turn. */
			wait_ms?: number | undefined;
			/** Only asks what became of this message; nothing is read. */
			delivery_id?: string | undefined;
		},
		signal?: AbortSignal,
	): Promise<
		ThreadOutcome<{
			thread_id: string;
			items: { seq: number; role: string; content: string }[];
			truncated: boolean;
			next_cursor?: string;
			older_cursor?: string;
			wait?: { outcome: "settled" | "timeout" | "cancelled" | "ended" | "not_waited"; status: string; waited_ms: number };
			delivery?: { delivery_id: string; state: string; reason?: string };
		}>
	>;
	/** With `binding_id` the text comes from the bound chat and `idempotency_key` is the id of the chat's event. */
	send(
		input: ThreadScope &
			ThreadKey & {
				thread?: string | undefined;
				text: string;
				mode?: "auto" | "steer" | "follow_up" | undefined;
				expected_turn_id?: string | undefined;
				binding_id?: string | undefined;
				author?: ThreadAuthor | undefined;
				/** Replaces the earlier message of this caller under the same key that the session has not read yet. Not with binding_id. */
				collapse_key?: string | undefined;
			},
	): Promise<ThreadOutcome<{ delivery_id: string; delivery: { kind: "started" | "steered" | "queued" | "queued_offline" }; deduplicated: boolean; collapsed?: true; woken?: true; not_woken?: { reason: "folder_missing"; path: string } | { reason: "start_failed"; path: string; message: string } }>>;
	/** Stops the running turn and the background work it started. */
	interrupt(
		input: ThreadScope & ThreadKey & { thread: string; turn_id?: string | undefined },
	): Promise<ThreadOutcome<{ thread_id: string; interrupted: boolean; turn_id?: string; background: { id: string; title: string; kind: "job" | "helper" }[]; deduplicated: boolean }>>;
	/** Closes a session without a terminal. Unread messages refuse it unless `force`; `graceful` lets the running turn end within `wait_ms`. */
	close(
		input: ThreadScope & ThreadKey & { thread: string; force?: boolean | undefined; graceful?: boolean | undefined; wait_ms?: number | undefined },
	): Promise<ThreadOutcome<{ thread_id: string; closed: boolean; reason: string; dropped_deliveries: string[]; deduplicated: boolean }>>;
	/** Sets a session aside, or with `archived: false` back; `list` leaves archived ones out unless asked for them. */
	archive(input: ThreadScope & { thread: string; archived?: boolean | undefined }): Promise<ThreadOutcome<{ thread_id: string; archived: boolean }>>;
	/** Withdraws a message of this caller that the session has not begun on. */
	retract(input: ThreadScope & { thread: string; delivery_id: string }): Promise<ThreadOutcome<{ thread_id: string; delivery_id: string; retracted: boolean; reason: "retracted" | "too_late"; status: string }>>;
	bind(
		input: ThreadScope &
			ThreadKey & {
				session: string;
				platform: string;
				account_id: string;
				chat_id: string;
				thread_id?: string | undefined;
				root_message_id?: string | undefined;
				progress_message_id?: string | undefined;
				direction?: { inbound: boolean; outbound: boolean } | undefined;
				inbound_mode?: string | undefined;
				outbound_events?: readonly string[] | undefined;
				policy_id?: string | undefined;
				/** null: until it is unbound. */
				ttl_seconds?: number | null | undefined;
			},
	): Promise<ThreadOutcome<{ binding: { binding_id: string; revision: number }; deduplicated: boolean }>>;
	unbind(input: ThreadKey & { binding_id: string; expected_revision: number }): Promise<ThreadOutcome<{ already_closed: boolean; in_flight: string[] }>>;
	rebind(input: ThreadScope & ThreadKey & { binding_id: string; expected_revision: number; session: string }): Promise<ThreadOutcome<{ closed: string[] }>>;
	bindings(
		input?: ThreadScope & {
			session?: string | undefined;
			platform?: string | undefined;
			account_id?: string | undefined;
			chat_id?: string | undefined;
			thread_id?: string | undefined;
			status?: string | undefined;
			cursor?: string | undefined;
			limit?: number | undefined;
		},
	): Promise<ThreadOutcome<{ bindings: { binding_id: string; revision: number }[]; next_cursor: string | null }>>;
	report(
		input: ThreadScope & ThreadKey & { session: string; kind: string; text: string; binding_id?: string | undefined; request_id?: string | undefined; request_kind?: string | undefined },
	): Promise<ThreadOutcome<{ binding_id: string; cursor: number | null; reply_token: string | null; armed: boolean }>>;
	outbox(input: { binding_id: string; after_cursor?: number | undefined; limit?: number | undefined }): Promise<ThreadOutcome<{ rows: { cursor: number; event: string; text: string; reply_token: string | null }[]; next_cursor: number; acked_cursor: number }>>;
	/** Call it after the row was posted: what is acknowledged is not handed out again. */
	ack(input: { binding_id: string; cursor: number; provider_message_id?: string | undefined }): Promise<ThreadOutcome<{ acked_cursor: number; changed: boolean }>>;
	answer(input: { binding_id: string; reply_token: string; answer: string; author?: ThreadAuthor | undefined }): Promise<ThreadOutcome<{ cursor: number; session_durable_id: string }>>;
	/**
	 * Answers a question a session without a terminal waits for, by its request_id from `list`. A question about permission
	 * (`permission` in `waiting`) takes anything but no only with `person`: set it only when the user confirmed this very answer.
	 */
	answerQuestion(input: ThreadScope & { session: string; request_id: string; answer: string; person?: boolean | undefined }): Promise<ThreadOutcome<{ thread_id: string; request_id: string }>>;
}

/** Service name: "sessionModel". */
export interface SessionModelService {
	current(): ModelRef | undefined;
	list(): ModelRef[];
	/** Rejects and keeps the current model when the model is unknown. */
	set(model: ModelRef): Promise<void>;
}

export interface SkillInfo {
	name: string;
	description: string;
	/** Path of the skill's SKILL.md. */
	path: string;
	source: "bundled" | "user" | "project";
}

/** Service name: "skills". */
export interface SkillsService {
	/** Skills visible to a session in `cwd`, after precedence (project over user over bundled). */
	list(cwd: string): SkillInfo[];
	/** Text of a skill without its front matter, or undefined when there is no such skill. */
	body(name: string, cwd: string): string | undefined;
	/** Skill folders that were not loaded, with the reason. */
	problems(cwd: string): { path: string; message: string }[];
}
