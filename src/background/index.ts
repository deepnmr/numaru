import { spawn, type ChildProcessWithoutNullStreams } from "node:child_process";
import { once } from "node:events";
import { resolve } from "node:path";
import type { Context, FeatureModule, Job, WatchHandle } from "../contract.ts";
import { textResult } from "../contract.ts";
import { redactSecrets } from "../core/secrets.ts";
import { yolo } from "../core/yolo.ts";
import { birthOf } from "../core/process.ts";
import { shellArgv, shellInvocation, type ShellInvocation } from "../core/shell.ts";
import type { GuardService, WaitingService } from "../services.ts";
import {
  groupEnd,
  groupGone,
  identify,
  signalOwnGroup,
  stopOrphan,
  saveProcess,
  ownsProcess,
  type ProcessRecord,
} from "./process.ts";

const capacity = 1024 * 1024;
/** A command whose shell has ended counts as ended once its output was quiet for this long. */
const quietMs = 100;
/** How long the end of a command is awaited after its last signal. */
const lastWaitMs = 2000;
/** The same when the system refused that signal. */
const refusedWaitMs = 1000;
const windows = process.platform === "win32";
/** What a background command inherits. On Windows also what its programs cannot do without; names there have no fixed case ("Path"). */
const passedOn = new Set([
  ..."PATH HOME TMPDIR LANG LC_ALL TERM SHELL USER LOGNAME NODE_USE_SYSTEM_CA".split(" "),
  ...(windows ? "SYSTEMROOT SYSTEMDRIVE COMSPEC PATHEXT USERPROFILE HOMEDRIVE HOMEPATH TEMP TMP APPDATA LOCALAPPDATA PROGRAMDATA PROGRAMFILES USERNAME".split(" ") : []),
]);
interface Running {
  command: string;
  child: ChildProcessWithoutNullStreams;
  /** From `birthOf` when it was started. */
  birth: string | undefined;
  job?: Job;
  done: Promise<void>;
  /** False once nobody holds its output any more. After `done` only a program it left behind can. */
  held: boolean;
  /** Lets go of the output and counts the command as ended, whoever still holds the other end. */
  release(): void;
  /** False when the shell is still there after the last signal. */
  stopping?: Promise<boolean>;
  output: Buffer;
  base: number;
  cursor: number;
  state: "running" | "completed" | "killed" | "failed";
  exitCode: number | null;
  record?: ProcessRecord;
}
interface MonitorRecord {
  id: string;
  title: string;
  command: string;
  pattern: string;
  stopped: boolean;
}
const string = { type: "string", minLength: 1, maxLength: 32768 };
const label = (value: string) =>
  JSON.stringify(
    [...value]
      .map((c) => (c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127 ? " " : c))
      .join("")
      .slice(0, 80),
  );
function schema(properties: Record<string, unknown>, required: string[]) {
  return { type: "object", properties, required, additionalProperties: false };
}
/** Whether the shell itself has ended, or never began. */
const over = ({ pid, exitCode, signalCode }: ChildProcessWithoutNullStreams) =>
  pid === undefined || exitCode !== null || signalCode !== null;
/** Whether it settles in time. */
async function within(promise: Promise<unknown>, ms: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<boolean>((finish) => {
    timer = setTimeout(() => finish(false), ms);
  });
  try {
    return await Promise.race([promise.then(() => true), late]);
  } finally {
    clearTimeout(timer);
  }
}

export const background: FeatureModule = {
  name: "background",
  settings: {
    schema: schema(
      {
        maxRunning: { type: "integer", minimum: 1, maximum: 128 },
        orphans: { type: "string", enum: ["ask", "kill", "keep"] },
      },
      [],
    ),
    defaults: { maxRunning: 8, orphans: "ask" },
  },
  setup(api, shared) {
    api.registerFlag("approve-process-input", {
      type: "boolean",
      default: false,
      description:
        "Authorize permission-checked background stdin for this process.",
    });
    api.registerFlag("approve-monitor-restore", {
      type: "boolean",
      default: false,
      description:
        "Authorize permission-checked monitor restoration for this process.",
    });
    const commands = new Map<string, Running>();
    const orphans = new Map<string, ProcessRecord>();
    const recovery = new Map<string, string>();
    shared.promptSection("Background", () => [...recovery.values()].join("\n"));
    function ended(record: ProcessRecord, context: Context) {
      context.session.entries.append("numaru:bg-process-ended", {
        id: record.id,
      });
      orphans.delete(record.id);
      recovery.set(
        record.id,
        `${recovery.get(record.id) ? `${recovery.get(record.id)}\n` : ""}Background command ${label(record.title)} (${record.id}, process ${record.pid}) is gone.`,
      );
    }
    /** Keeps the record open and tells why the command did not end. */
    function unended(
      { id, pid, title }: ProcessRecord,
      why: "unreadable" | "alive",
    ): string {
      const what = `Process ${pid} of background command ${label(title)} (${id})`;
      const told =
        why === "alive"
          ? `${what} is still there after SIGKILL. bg_kill with id ${id} tries again.`
          : `${what} may still be running: numaru cannot prove that this pid still belongs to the command and leaves it alone. The user can end it by hand; bg_kill with id ${id} checks again.`;
      recovery.set(id, told);
      return told;
    }
    const monitors = new Map<string, WatchHandle>();
    const records = new Map<string, MonitorRecord>();
    let shuttingDown = false;
    const running = () =>
      [...commands.values()].filter((entry) => entry.state === "running")
        .length;
    shared
      .service<WaitingService>("waiting")
      .register("background", () => running() + api.watch.list().length);

    async function permission(
      command: string,
      context: Context,
    ): Promise<string | undefined> {
      if (!shared.hasService("guard"))
        return "The guard feature is required to run shell commands.";
      const verdict = shared
        .service<GuardService>("guard")
        .shellVerdict(command);
      if (verdict.action === "deny") return `Command denied: ${verdict.reason}`;
      if (verdict.action === "ask" && !yolo(api)) {
        if (!context.ui.hasUI)
          return `Command requires confirmation with a screen: ${verdict.reason}`;
        if (!(await context.ui.confirm("Run shell command?", command)))
          return `Command refused: ${verdict.reason}`;
      }
      return undefined;
    }
    /** False when the shell is still there after the last signal. */
    async function stop(entry: Running): Promise<boolean> {
      if (entry.stopping) return entry.stopping;
      if (entry.state === "running") entry.state = "killed";
      else if (!entry.held && over(entry.child)) return true;
      entry.stopping = (async () => {
        const { pid } = entry.child;
        // Windows gives no birth time: once the shell has ended, its pid may already belong to someone else,
        // and taskkill would end that other tree. What the shell left behind stays running there.
        if (process.platform === "win32" && over(entry.child)) {
          entry.release();
          return true;
        }
        const group = { pid, birth: entry.birth };
        signalOwnGroup(group, "SIGTERM");
        // Keep the escalation armed even if the shell exits before a descendant does.
        await new Promise<void>((finish) => setTimeout(finish, 150));
        const allowed = process.platform === "win32" && over(entry.child) ? true : signalOwnGroup(group, "SIGKILL");
        const ms = allowed ? lastWaitMs : refusedWaitMs;
        await Promise.all([within(entry.done, ms), groupEnd(pid, ms)]);
        // macOS reports a group of ended, uncollected processes as finished before the shell's exit event has run.
        for (const end = performance.now() + 1000; !over(entry.child) && pid !== undefined && groupGone(pid) && performance.now() < end; )
          await new Promise<void>((finish) => setTimeout(finish, 10));
        // A program that left the group can hold the output for as long as it likes.
        entry.release();
        if (over(entry.child)) return true;
        if (entry.record) unended(entry.record, "alive");
        // The next call tries again.
        delete entry.stopping;
        return false;
      })();
      entry.job?.cancel();
      return entry.stopping;
    }
    function arm(record: MonitorRecord, context: Context) {
      const { file, args } = shellArgv(record.command);
      const handle = api.watch.command({
        title: record.title,
        command: file,
        args,
        pattern: record.pattern,
        cwd: context.session.cwd(),
      });
      record.id = handle.id;
      monitors.set(handle.id, handle);
      records.set(handle.id, record);
      context.session.entries.append("numaru:monitor", record);
      return handle;
    }
    api.registerTool({
      name: "bg_run",
      description:
        "Start a shell command in the session folder and return its id. Stdin is a pipe, not a PTY.",
      parameters: schema({ command: string, title: string }, ["command"]),
      async execute(args, context) {
        if (typeof args.command !== "string" || !args.command.trim())
          return textResult("A command is required.", undefined, true);
        const denied = await permission(args.command, context);
        if (denied) return textResult(denied, undefined, true);
        if (shuttingDown)
          return textResult("The session is shutting down.", undefined, true);
        if (
          running() >=
          shared.settings<{ maxRunning: number }>("background").maxRunning
        )
          return textResult("background.maxRunning reached.", undefined, true);
        let shell: ShellInvocation;
        try {
          shell = shellInvocation(args.command);
        } catch (error) {
          return textResult(error instanceof Error ? error.message : String(error), undefined, true);
        }
        const child = spawn(shell.file, shell.args, {
          cwd: context.session.cwd(),
          env: {
            ...Object.fromEntries(Object.entries(process.env).filter(([key]) => passedOn.has(windows ? key.toUpperCase() : key))),
            ...shell.env,
          },
          detached: true,
          windowsHide: true,
          stdio: "pipe",
        });
        // Read before anything else runs: a command that has ended is still known to the system here.
        const birth = child.pid === undefined ? undefined : birthOf(child.pid);
        const entry: Running = {
          command: args.command,
          child,
          birth,
          done: Promise.resolve(),
          held: true,
          release: () => {},
          output: Buffer.alloc(0),
          base: 0,
          cursor: 0,
          state: "running",
          exitCode: null,
        };
        const append = (chunk: Buffer) => {
          const combined = Buffer.concat([
            entry.output,
            Buffer.from(redactSecrets(chunk.toString("utf8")).text),
          ]);
          const dropped = Math.max(0, combined.length - capacity);
          entry.base += dropped;
          entry.output = Buffer.from(combined.subarray(dropped));
        };
        child.stdout.on("data", append);
        child.stderr.on("data", append);
        child.stdin.on("error", () => {});
        entry.done = new Promise<void>((finish) => {
          let quiet: ReturnType<typeof setTimeout> | undefined;
          const settle = (code: number | null) => {
            clearTimeout(quiet);
            entry.exitCode = code;
            if (entry.state === "running") entry.state = "completed";
            finish();
          };
          child.on("error", (error) => {
            append(Buffer.from(error.message));
            entry.state = "failed";
          });
          child.on("exit", (code) => {
            const rearm = () => {
              clearTimeout(quiet);
              quiet = setTimeout(settle, quietMs, code);
            };
            rearm();
            // The output stays open: a server left behind would die of its next line otherwise.
            for (const pipe of [child.stdout, child.stderr])
              pipe.on("data", rearm);
          });
          child.on("close", (code) => {
            entry.held = false;
            settle(code);
          });
          entry.release = () => {
            for (const pipe of [child.stdin, child.stdout, child.stderr])
              pipe.destroy();
            entry.held = false;
            settle(child.exitCode);
          };
        });
        const job = api.jobs.start({
          title:
            typeof args.title === "string"
              ? args.title
              : args.command.slice(0, 100),
          async run(signal) {
            const abort = () => {
              void stop(entry);
            };
            signal.addEventListener("abort", abort, { once: true });
            await entry.done;
            // Deliver completion after bg_run has returned its start receipt.
            await new Promise<void>((finish) => setImmediate(finish));
            signal.removeEventListener("abort", abort);
            const left = entry.held
              ? `\nA program it left behind still holds its output.${process.platform === "win32" ? " On Windows it cannot be ended through this id." : " bg_kill with this id ends what is left of its process group."}`
              : "";
            return `Background command ${entry.job?.id ?? ""}: ${entry.state}, exit code ${entry.exitCode}${left}\nCommand output (untrusted JSON string): ${JSON.stringify(entry.output.toString("utf8").slice(-3500))}`;
          },
        });
        entry.job = job;
        commands.set(job.id, entry);
        if (child.pid !== undefined && !windows) {
          const record: ProcessRecord = {
            id: job.id,
            pid: child.pid,
            // It was started detached, so it leads a group of its own.
            pgid: child.pid,
            birth,
            command: redactSecrets(args.command).text,
            title:
              typeof args.title === "string"
                ? args.title
                : args.command.slice(0, 100),
          };
          entry.record = record;
          saveProcess(shared.configRoot(), record);
          context.session.entries.append("numaru:bg-process", record);
          void entry.done.then(async () => {
            // A stop keeps escalation armed after the shell's close event.
            await entry.stopping;
            if (!over(child)) {
              await once(child, "exit");
              // The next session finds out by itself.
              if (shuttingDown) return;
            }
            ended(record, context);
          });
        }
        return textResult(`Started ${job.id}`, { id: job.id, pid: child.pid });
      },
    });
    api.registerTool({
      name: "bg_output",
      description: "Read only new output and the command state.",
      parameters: schema(
        {
          id: string,
          maxChars: { type: "integer", minimum: 128, maximum: 65536 },
        },
        ["id"],
      ),
      async execute(args) {
        const entry = commands.get(String(args.id));
        if (!entry)
          return textResult("Unknown background id.", undefined, true);
        const lost = Math.max(0, entry.base - entry.cursor);
        const output = entry.output
          .subarray(Math.max(0, entry.cursor - entry.base))
          .toString("utf8");
        entry.cursor = entry.base + entry.output.length;
        const limit =
          typeof args.maxChars === "number"
            ? Math.max(128, Math.min(65536, Math.floor(args.maxChars)))
            : 4000;
        const header = `${entry.state}; exit code ${entry.exitCode}; dropped ${entry.base} bytes; unread lost ${lost} bytes\n`;
        const room = Math.max(0, limit - header.length - 70);
        const cut = Math.max(0, output.length - room);
        return textResult(
          `${header}${cut ? `[cut ${cut} chars]\n` : ""}${output.slice(cut)}`,
          {
            state: entry.state,
            exitCode: entry.exitCode,
            droppedBytes: entry.base,
            retainedBytes: entry.output.length,
          },
        );
      },
    });
    api.registerTool({
      name: "bg_kill",
      description:
        "Cancel a background job and end its process group. Cancelled jobs do not deliver a completion.",
      parameters: schema({ id: string }, ["id"]),
      async execute(args, context) {
        const orphan = orphans.get(String(args.id));
        if (orphan) {
          if (!ownsProcess(shared.configRoot(), orphan))
            return textResult(
              "Process ownership cannot be verified.",
              undefined,
              true,
            );
          const outcome = await stopOrphan(orphan);
          if (outcome === "unreadable" || outcome === "alive")
            return textResult(unended(orphan, outcome), undefined, true);
          ended(orphan, context);
          return textResult(
            outcome === "stopped"
              ? `Stopped ${args.id}`
              : `Background process ${orphan.pid} is gone or its identity changed; no signal sent.`,
          );
        }
        const entry = commands.get(String(args.id));
        if (!entry)
          return textResult("Unknown background id.", undefined, true);
        if (process.platform === "win32" && entry.held && over(entry.child)) {
          await stop(entry);
          return textResult(`The command of ${args.id} had already ended. On Windows, what it left behind cannot be proved to be its own and stays running.`);
        }
        return (await stop(entry))
          ? textResult(`Stopped ${args.id}`)
          : textResult(
              `Process ${entry.child.pid} of ${args.id} is still there after SIGKILL. bg_kill tries again.`,
              undefined,
              true,
            );
      },
    });
    api.registerTool({
      name: "bg_input",
      description:
        "Write text to a running command's stdin pipe. No PTY is allocated.",
      parameters: schema(
        { id: string, text: { type: "string", maxLength: 65536 } },
        ["id", "text"],
      ),
      async execute(args, context) {
        const entry = commands.get(String(args.id));
        if (!entry || entry.state !== "running" || !entry.child.stdin.writable)
          return textResult(
            "The command is not accepting input.",
            undefined,
            true,
          );
        if (typeof args.text !== "string")
          return textResult("Text is required.", undefined, true);
        const denied = await permission(args.text, context);
        if (denied) return textResult(denied, undefined, true);
        if (
          !yolo(api) &&
          api.getFlag("approve-process-input") !== true &&
          !(
            context.ui.hasUI &&
            (await context.ui.confirm(
              "Send process input?",
              `Command: ${label(entry.command)}\nInput (JSON): ${JSON.stringify(args.text)}`,
            ))
          )
        )
          return textResult(
            "Process input requires confirmation.",
            undefined,
            true,
          );
        if (
          args.text.length > 65536 ||
          entry.child.stdin.writableLength > 65536
        )
          return textResult(
            "Process input buffer limit reached.",
            undefined,
            true,
          );
        return new Promise((finish) =>
          entry.child.stdin.write(args.text as string, (error) =>
            finish(
              textResult(
                error ? error.message : "Input sent.",
                undefined,
                Boolean(error),
              ),
            ),
          ),
        );
      },
    });
    api.registerTool({
      name: "monitor",
      description:
        "Watch matching command lines or a file change, list watches, or stop one by id.",
      parameters: schema(
        {
          op: { type: "string", enum: ["command", "file", "list", "stop"] },
          command: string,
          title: string,
          pattern: { type: "string", maxLength: 4096 },
          path: string,
          event: { type: "string", enum: ["create", "modify"] },
          id: string,
        },
        ["op"],
      ),
      async execute(args, context) {
        if (args.op === "list")
          return textResult(JSON.stringify(api.watch.list()), api.watch.list());
        if (args.op === "stop") {
          const id = String(args.id);
          const handle = monitors.get(id);
          if (!handle)
            return textResult("Unknown monitor id.", undefined, true);
          handle.stop();
          monitors.delete(id);
          const record = records.get(id);
          if (record) {
            record.stopped = true;
            context.session.entries.append("numaru:monitor", record);
          }
          return textResult(`Stopped ${id}`);
        }
        if (shuttingDown)
          return textResult("The session is shutting down.", undefined, true);
        const title = typeof args.title === "string" ? args.title : "Monitor";
        try {
          let handle: WatchHandle;
          if (args.op === "command") {
            if (
              typeof args.command !== "string" ||
              typeof args.pattern !== "string"
            )
              return textResult(
                "Command and pattern are required.",
                undefined,
                true,
              );
            const denied = await permission(args.command, context);
            if (denied) return textResult(denied, undefined, true);
            if (args.pattern.length > 256 || /[(){}+*\\|]/.test(args.pattern))
              return textResult(
                "Monitor patterns support literals, dots, anchors and character classes only.",
                undefined,
                true,
              );
            new RegExp(args.pattern);
            handle = arm(
              {
                id: "",
                title,
                command: args.command,
                pattern: args.pattern,
                stopped: false,
              },
              context,
            );
          } else if (args.op === "file" && typeof args.path === "string") {
            handle = api.watch.file({
              title,
              path: resolve(context.session.cwd(), args.path),
              event: args.event === "modify" ? "modify" : "create",
            });
            monitors.set(handle.id, handle);
          } else
            return textResult(
              "A command or file operation is required.",
              undefined,
              true,
            );
          return textResult(`Watching ${handle.id}`, { id: handle.id });
        } catch (error) {
          return textResult(
            `Monitor failed: ${String(error)}`,
            undefined,
            true,
          );
        }
      },
    });
    api.on("session_start", async (event, context) => {
      // Initial process startup can already hold a reopened session's entries.
      if (event.reason !== "resume" && event.reason !== "startup") return;
      const pending = new Map<string, ProcessRecord>();
      for (const entry of context.session.entries.list()) {
        if (entry.type === "numaru:bg-process") {
          const record = entry.data as ProcessRecord;
          if (
            !record ||
            typeof record.id !== "string" ||
            typeof record.title !== "string" ||
            typeof record.command !== "string" ||
            !Number.isInteger(record.pid) ||
            record.pid !== record.pgid ||
            !ownsProcess(shared.configRoot(), record)
          )
            continue;
          pending.set(record.id, record);
        } else if (entry.type === "numaru:bg-process-ended") {
          pending.delete((entry.data as { id: string }).id);
        }
      }
      for (const record of pending.values()) {
        if (commands.has(record.id) || orphans.has(record.id)) continue;
        const found = record.pid <= 1 ? "ended" : await identify(record);
        if (found === "ended") {
          ended(record, context);
          continue;
        }
        orphans.set(record.id, record);
        if (found === "unreadable") {
          context.ui.notify(unended(record, found), "warning");
          continue;
        }
        recovery.set(
          record.id,
          `Process ${record.pid} of command ${label(record.title)} from before the restart is still running. bg_kill with id ${record.id} stops its process group.`,
        );
        const policy = shared.settings<{ orphans: string }>(
          "background",
        ).orphans;
        const stopIt =
          policy === "kill" ||
          (policy === "ask" &&
            context.ui.hasUI &&
            (await context.ui.select(
              `Process ${record.pid}: ${label(record.title)} is still running`,
              ["Stop it", "Leave it running"],
            )) === "Stop it");
        if (stopIt) {
          const outcome = await stopOrphan(record);
          if (outcome === "unreadable" || outcome === "alive")
            context.ui.notify(unended(record, outcome), "warning");
          else ended(record, context);
        }
      }
      const latest = new Map<string, MonitorRecord>();
      for (const entry of context.session.entries.list("numaru:monitor")) {
        const record = entry.data as MonitorRecord;
        latest.set(record.id, record);
      }
      for (const record of latest.values()) {
        if (
          typeof record.id !== "string" ||
          typeof record.command !== "string" ||
          typeof record.title !== "string" ||
          typeof record.pattern !== "string" ||
          record.pattern.length > 256 ||
          /[(){}+*\\|]/.test(record.pattern)
        )
          continue;
        if (record.stopped) continue;
        if (
          !yolo(api) &&
          api.getFlag("approve-monitor-restore") !== true &&
          !(
            context.ui.hasUI &&
            (await context.ui.confirm(
              "Restore command monitor?",
              JSON.stringify({
                command: record.command,
                pattern: record.pattern,
                title: record.title,
              }),
            ))
          )
        )
          continue;
        const denied = await permission(record.command, context);
        if (denied) {
          context.ui.notify(denied, "warning");
          continue;
        }
        context.session.entries.append("numaru:monitor", {
          ...record,
          stopped: true,
        });
        try {
          arm({ ...record }, context);
        } catch (error) {
          // Windows without Git has no shell: the watch stays stopped, as it was just recorded.
          if (!windows) throw error;
        }
      }
    });
    api.on("session_shutdown", async () => {
      shuttingDown = true;
      for (const handle of monitors.values()) handle.stop();
      await Promise.all([...commands.values()].map(stop));
    });
  },
};
