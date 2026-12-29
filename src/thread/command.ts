// /threads: the person picks one of the open sessions and writes to it, stops its turn, closes or archives it. With words
// after it, the command works by the threads skill instead.
import type { Api, Context } from "../contract.ts";
import { lineForTerminal } from "../core/terminal-text.ts";
import type { SkillsService, ThreadOutcome, ThreadsService } from "../services.ts";

interface Row {
  thread_id: string;
  name: string | null;
  state?: string;
  surface?: string;
  cwd: string;
  archived?: true;
}
const write = "Write to it";
const stop = "Stop its turn and what it started in the background";
const close = "Close it";
const shown = (result: ThreadOutcome<object>, done: string, ui: Context["ui"]) =>
  result.kind === "ok" ? ui.notify(done, "info") : ui.notify(lineForTerminal(`${result.error.message} ${result.error.next_action}`), "error");

export function registerThreadsCommand(api: Api, threads: ThreadsService, skills: () => SkillsService | undefined): void {
  async function pick(all: boolean, context: Context): Promise<void> {
    const { ui } = context;
    const listed = await threads.list({ all_scope: all, state: ["idle", "mid_turn", "waiting_question", "compacting", "not_answering", "archived"] });
    if (listed.kind === "error") return shown(listed, "", ui);
    const own = context.session.id();
    const rows = (listed.threads as Row[]).filter((row) => row.thread_id !== own);
    if (rows.length === 0) return ui.notify(all ? "No other session is open." : "No other session is open in this workspace. /threads all shows every workspace.", "info");
    const labels = new Map(rows.map((row) => [[row.name ?? row.thread_id.slice(0, 8), row.state ?? "?", row.thread_id.slice(0, 8), row.cwd].map(lineForTerminal).join("  "), row]));
    const chosen = labels.get((await ui.select("Session", [...labels.keys()])) ?? "");
    if (!chosen) return;
    const name = lineForTerminal(chosen.name ?? chosen.thread_id.slice(0, 8));
    const thread = chosen.thread_id;
    const archive = chosen.archived ? "Take it out of the archive" : "Archive it";
    const action = await ui.select(name, [write, stop, close, archive]);
    if (action === write) {
      const text = (await ui.input(`Message to ${name}`))?.trim();
      if (!text) return;
      const sent = await threads.send({ thread, text, all_scope: true });
      return shown(sent, `Sent to ${name}: ${sent.kind === "ok" ? sent.delivery.kind.replace("_", " ") : ""}.`, ui);
    }
    if (action === stop) {
      const stopped = await threads.interrupt({ thread, all_scope: true });
      const background = stopped.kind === "ok" ? stopped.background.length : 0;
      return shown(stopped, stopped.kind === "ok" && !stopped.interrupted ? `${name} had no turn running.` : `Stopped the turn of ${name}${background ? ` and ${background} background job(s)` : ""}.`, ui);
    }
    if (action === archive) return shown(await threads.archive({ thread, archived: !chosen.archived, all_scope: true }), chosen.archived ? `${name} is back in the list.` : `${name} is archived.`, ui);
    if (action !== close) return;
    const closed = await threads.close({ thread, all_scope: true });
    if (closed.kind === "ok" || closed.error.code !== "turn_active") return shown(closed, `Closed ${name}.`, ui);
    const unread = (closed.error.details?.pending_deliveries as string[] | undefined)?.length ?? 0;
    const force = `Close it now and drop ${unread || "its"} unread message(s)`;
    const graceful = "Let its turn end, then close it";
    const how = await ui.select(`${name} has not read everything yet`, [force, graceful, "Keep it open"]);
    if (how === force) return shown(await threads.close({ thread, all_scope: true, force: true }), `Closed ${name}.`, ui);
    if (how === graceful) return shown(await threads.close({ thread, all_scope: true, graceful: true }), `Closed ${name} after its turn.`, ui);
  }

  api.registerCommand("threads", {
    description: "Pick an open session, then write to it, stop it, close or archive it; /threads all for every workspace, /threads <request> to work by the threads skill.",
    async run(args, context) {
      const words = args.trim();
      if (words === "" || words === "all") {
        if (!context.ui.hasUI) return context.ui.notify("/threads needs a screen to pick from. Use nmr thread list instead.", "error");
        return pick(words === "all", context);
      }
      const body = skills()?.body("threads", context.cwd);
      if (!body) return context.ui.notify("The threads skill is unavailable.", "error");
      context.session.sendUserMessage(`${body}\n\n## User request (JSON string)\n${JSON.stringify(words)}`);
    },
  });
}
