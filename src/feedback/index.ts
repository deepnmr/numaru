// `/bug-report`: a problem report written to a file on this computer, shown in full before it is written. Nothing is
// sent; the person decides where the file goes.
import { randomBytes } from "node:crypto";
import { arch, platform, release } from "node:os";
import { dirname, join } from "node:path";
import type { Context, FeatureModule } from "../contract.ts";
import { workerRole } from "../core/launch.ts";
import { ensurePrivateDir, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { heldElsewhere, ownMark } from "../core/process.ts";
import { blankSecrets, logText, mask, messageLimit, transcriptText } from "./collect.ts";
import { createCrashMarker } from "./crash.ts";

/** The engine's terminal takes `/bug` for its own report to the upstream project, even in a build that has none. */
export const command = "bug-report";
const write = "Write the report file";
const look = "See exactly what is written";
const cancel = "Cancel";

interface Section {
  title: string;
  text: string;
}

export function createFeedback(now: () => Date = () => new Date()): FeatureModule {
  return {
    name: "feedback",
    setup(api, shared) {
      const folder = () => join(dirname(api.settings.path()), "feedback");
      const marker = createCrashMarker(folder(), { pid: process.pid, alive: (pid, mark, writtenAt) => heldElsewhere({ pid, mark, writtenAt }), mark: ownMark, now });
      let tracking = false;
      /** Runs that stopped without a clean end; the next report names them, once. */
      let stopped: string[] = [];

      api.on("session_start", (_event, context) => {
        // Only a terminal has a person at it who can tell what happened before a crash.
        if (tracking || context.mode !== "tui" || !context.ui.hasUI || process.env[workerRole]) return;
        tracking = true;
        try {
          stopped = [...stopped, ...marker.takeStopped()];
          marker.markRunning();
        } catch (error) {
          api.emit("feedback_marker_failed", { error: error instanceof Error ? error.message : String(error) });
          return;
        }
        if (stopped.length > 0)
          context.ui.notify(`numaru stopped unexpectedly last time. /${command} writes a problem report to a file on this computer; you see all of it first, and nothing is sent.`, "info");
      });
      // The engine ends with "quit" on Ctrl+C, Ctrl+D, SIGHUP and SIGTERM as well. A reload or a new session goes on in this process.
      api.on("session_shutdown", (event) => {
        if (event.reason === undefined || event.reason === "quit") marker.markStopped();
      });

      function sections(description: string, context: Context): Section[] {
        const { session } = context;
        const model = session.model.current();
        const at = now();
        let settings: unknown;
        try {
          settings = readJsonFile(api.settings.path()) ?? {};
        } catch (error) {
          settings = { unreadable: error instanceof Error ? error.message : String(error) };
        }
        const found: Section[] = [
          { title: "Description", text: description },
          {
            title: "App and system",
            text: [
              `${api.layer.name} ${api.layer.version} · ${api.engine.displayName} ${api.engine.version} (layer API ${api.engine.apiVersion}) · node ${process.versions.node} · bun ${process.versions.bun ?? "none"}`,
              `${platform()} ${release()} · ${arch()} · ${Intl.DateTimeFormat().resolvedOptions().locale} · ${context.mode}`,
              `written ${at.toISOString()} (${Intl.DateTimeFormat().resolvedOptions().timeZone})`,
            ].join("\n"),
          },
          {
            title: `This conversation (last ${messageLimit} messages)`,
            text: [`session ${session.id() ?? "unknown"} · model ${model ? `${model.provider}/${model.id}` : "unknown"}`, `cwd ${session.cwd()}`, transcriptText(session.messages())].join("\n"),
          },
        ];
        const logs = logText(shared.agentDir(), at);
        if (logs !== "") found.push({ title: "Logs of the last 15 minutes", text: logs });
        if (stopped.length > 0) found.push({ title: "Runs that stopped without a clean end", text: stopped.map((start) => `A run started ${start} ended without a clean stop.`).join("\n") });
        found.push({ title: "Settings", text: `\`\`\`json\n${JSON.stringify(blankSecrets(settings), null, 2)}\n\`\`\`` });
        return found;
      }

      api.registerCommand(command, {
        description: `Write a problem report to a file on this computer, after you have seen it. Nothing is sent: /${command} [what went wrong]`,
        async run(args, context) {
          const { ui } = context;
          if (!ui.hasUI) {
            ui.notify(`/${command} needs a screen to show the report before it is written.`, "warning");
            return;
          }
          const description = args.trim() || (await ui.input("What went wrong?", "What happened, and what did you expect?"))?.trim();
          if (!description) return;
          const extra = shared.settings<{ extraPatterns?: string[] }>("guard").extraPatterns ?? [];
          let masked = 0;
          const parts = sections(description, context).map(({ title, text }) => {
            const clean = mask(text, extra);
            masked += clean.masked;
            return `## ${title}\n\n${clean.text}`;
          });
          const report = [`# Problem report of ${api.layer.name}`, "This file was written on this computer and sent nowhere. Look it over before you hand it to anybody.", ...parts].join("\n\n");
          const notice = `The report holds your description, versions of the programs, the last ${messageLimit} messages of this conversation and your settings. ${masked} value(s) that looked like a password, key or token were masked. It goes into a file on this computer; nothing is sent.`;
          for (;;) {
            const choice = await ui.select(notice, [write, look, cancel]);
            if (choice === look) {
              ui.notify(report, "info");
              continue;
            }
            if (choice !== write) return ui.notify("No report was written.", "info");
            break;
          }
          const stamp = now().toISOString().replace(/[-:]/g, "").replace(/\.\d+Z$/, "Z");
          const path = join(ensurePrivateDir(folder()), `report-${stamp}-${randomBytes(3).toString("hex")}.md`);
          try {
            writePrivateFile(path, `${report}\n`);
          } catch (error) {
            ui.notify(`The report could not be written: ${error instanceof Error ? error.message : String(error)}`, "error");
            return;
          }
          stopped = [];
          ui.notify(`The report is in ${path}. Nothing was sent; attach the file to an issue or a message yourself if you want to.`, "info");
        },
      });
    },
  };
}
export const feedback: FeatureModule = createFeedback();
