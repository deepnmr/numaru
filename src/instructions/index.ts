import { existsSync, readdirSync, realpathSync } from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import type { Context, FeatureModule } from "../contract.ts";
import { trustedWorkspace } from "../shared.ts";
import { workerRole } from "../core/launch.ts";
import { readPrivateText } from "../core/private-files.ts";
import { warn } from "../core/notice.ts";

export const baseInstructions = `You are working with numaru; its command is nmr.
Before large work, write a plan with steps and verification.
Track concrete outcomes with todo and update them as work changes.
Delegate independent parts with task and combine the returned evidence.
Read relevant code and load matching skills before changing it.
Use code_diagnostics to check changes and verify behavior with evidence.
Use bg_run and monitor for work that finishes later.
Save durable facts and decisions with memory.
Ask only when the answer changes the work; otherwise choose a safe default.`;

/**
 * How a changed setting comes into force depends on where the session runs, and only this section tells the model which
 * place that is. Without it, it offers /reload to a program that drives the session and has no such command.
 */
export function applyingSettings(mode: Context["mode"], path: string): string {
  const live = `Saved changes to ${path} apply when the setting is next used. Only the features named in "disabled", the list of skills and the code of numaru itself are read when the session starts.`;
  const noKeys = "has no slash commands and no keys of the terminal, so never tell the user to type a command or press a key";
  switch (mode) {
    case "tui":
      return `This session runs in the numaru terminal. ${live} For those the user runs /reload or opens a new session with /new.`;
    case "rpc":
      return `This session is driven by another program over RPC, which ${noKeys}. ${live} For those that program opens a new session.`;
    case "print":
    case "json":
      return `This is a run that answers once and ends, which ${noKeys}. It reads the settings when it starts, so a change applies to the next run.`;
  }
}

const workerInstructions = `You are a helper that carries out one piece of work for another session.
Keep to the scope you were given. Read relevant code before changing it, and check your changes.
Nobody answers questions here: choose a safe default and say in your answer what you chose.
End with what you did, the files you touched and the evidence. Say plainly what you could not do.`;

export const instructions: FeatureModule = {
  name: "instructions",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        rulesBudget: { type: "integer", minimum: 1000, maximum: 40000 },
      },
    },
    defaults: { rulesBudget: 8000 },
  },
  setup(api, shared) {
    // Definitions that were left out or that a project replaced: the person should know which helpers they get.
    let told = "";
    api.on("session_start", (_event, context) => {
      if (process.env[workerRole] || !shared.hasService("delegate")) return;
      const { problems } = shared.service<{ problems(): { path: string; message: string }[] }>("delegate");
      const text = problems().map(({ path, message }) => `${path}: ${message}`).join("; ");
      if (text !== "" && text !== told) warn(context, `Agent definitions: ${text}`);
      told = text;
    });
    shared.promptSection("Working with numaru", () => (process.env[workerRole] ? workerInstructions : baseInstructions));
    shared.promptSection("Applying settings", (context) => (process.env[workerRole] ? "" : applyingSettings(context.mode, api.settings.path())));
    shared.promptSection("Project rules", (context) => {
      if (!trustedWorkspace(api, context.cwd)) return "";
      const folder = join(context.cwd, ".numaru", "rules");
      if (!existsSync(folder)) return "";
      const outside = relative(realpathSync(context.cwd), realpathSync(folder));
      if (
        outside === ".." ||
        outside.startsWith("../") ||
        isAbsolute(outside)
      ) {
        api.emit("instructions_rules_ignored", {
          path: folder,
          message: "Rules folder points outside the project",
        });
        return "";
      }
      const budget = shared.settings<{ rulesBudget: number }>(
        "instructions",
      ).rulesBudget;
      const files = readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile() && entry.name.endsWith(".md"))
        .map((entry) => entry.name)
        .sort();
      const parts: string[] = [];
      // Reserve the omission notice first so headings and notices count toward the cap.
      let used = 0;
      for (let i = 0; i < files.length; i++) {
        const name = files[i]!;
        const text = `### ${name}\n${readPrivateText(join(folder, name), 256 * 1024).trim()}`;
        const notice = `\n\nCut or left out: ${files.slice(i).join(", ")}`;
        const separator = parts.length ? "\n\n" : "";
        if (
          used + separator.length + text.length <= budget &&
          (i === files.length - 1 ||
            used +
              separator.length +
              text.length +
              `\n\nCut or left out: ${files.slice(i + 1).join(", ")}`.length <=
              budget)
        ) {
          parts.push(separator + text);
          used += separator.length + text.length;
        } else {
          const available = Math.max(
            0,
            budget - used - notice.length - separator.length,
          );
          parts.push(separator + text.slice(0, available), notice);
          break;
        }
      }
      return parts.join("").slice(0, budget);
    });
  },
};
