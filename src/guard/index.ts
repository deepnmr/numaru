import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { FeatureModule } from "../contract.ts";
import { holdsSecret, redactSecrets } from "../core/secrets.ts";
import type { GuardService, SkillsService } from "../services.ts";
import { memoryRole } from "../core/launch.ts";
import { yolo } from "../core/yolo.ts";
import { readBeforeEdit, target } from "./read-before-edit.ts";
import { ghCommand, ghHint } from "./gh.ts";
import { fileVerdict, mentionsPrivatePath } from "./shell-rules.ts";

interface Settings {
  readBeforeEdit: boolean;
  redact: boolean;
  extraPatterns: string[];
  githubHint: boolean;
}

export interface GuardWithDiagnostics extends GuardService {
  problems(): { key: string; message: string }[];
}

export const guard: FeatureModule = {
  name: "guard",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        redact: { type: "boolean" },
        readBeforeEdit: { type: "boolean" },
        extraPatterns: {
          type: "array",
          maxItems: 64,
          items: { type: "string", minLength: 1, maxLength: 1024 },
        },
        githubHint: { type: "boolean", description: "After a shell command that runs gh, name the command of the github skill that does the same, once in a session" },
      },
    },
    defaults: { redact: true, extraPatterns: [], readBeforeEdit: true, githubHint: true },
  },
  setup(api, shared) {
    api.registerFlag("yolo", {
      type: "boolean",
      default: false,
      description: "Run shell commands without asking, and skip numaru plan, task-merge, process-input and monitor-restore confirmations, for this process and its helpers. Deny rules still apply; other tools still ask.",
    });
    api.approveShell(() => yolo(api));
    api.on("session_start", (_event, context) => {
      if (!yolo(api)) return;
      context.ui.setStatus("yolo", "YOLO: convenience approvals on");
      context.ui.notify(
        "YOLO enabled for this process: every shell command runs without asking, also rm -rf, sudo and git push --force, and plan execution, task merges, process input and monitor restoration skip confirmation. Deny rules, private-file protection, project trust and the questions of other tools still apply. Not a sandbox.",
        "warning",
      );
    });
    const path = join(shared.agentDir(), "engine.json");
    const settings = () => shared.settings<Settings>("guard");
    const service: GuardWithDiagnostics = {
      shellVerdict: (command) => fileVerdict(path, command),
      redact: (text) => redactSecrets(text, settings().extraPatterns),
      holdsSecret: (text) => holdsSecret(text, settings().extraPatterns),
      problems: () =>
        settings().extraPatterns.flatMap((source, i) => {
          try {
            new RegExp(source, "g");
            return [];
          } catch {
            return [
              {
                key: "guard.extraPatterns[" + i + "]",
                message: "Invalid regular expression",
              },
            ];
          }
        }),
    };
    shared.provide("guard", service);
    api.on("tool_call", async ({ toolName, input }, context) => {
      if (!["edit", "write"].includes(toolName) || typeof input.path !== "string") return;
      try {
        const protectedPaths = [path, api.settings.path()].map(file => target(context.cwd, file, true));
        const original = input.path;
        const candidates = [original];
        if (toolName === "edit") {
          const decoded = original.startsWith("file://") ? fileURLToPath(original) : original;
          candidates.push(decoded.replace(/[\u00a0\u2000-\u200a\u202f\u205f\u3000]/g, " "));
        }
        if (!candidates.some(file => protectedPaths.includes(target(context.cwd, file, true)))) return;
      } catch {
        return { block: true, reason: "Cannot resolve the settings path safely." };
      }
      if (!context.ui.hasUI || !(await context.ui.confirm(
        "Change safety settings",
        "Allow this tool to change user permissions or layer settings?",
      ))) return { block: true, reason: "Changing safety settings requires user approval." };
    });
    api.on("tool_call", ({ toolName, input }) => {
      if ((toolName === "bash" || toolName === "powershell") &&
          typeof input.command === "string" && mentionsPrivatePath(input.command))
        return { block: true, reason: "Private file path (deny)" };
      return undefined;
    });
    let hinted = false;
    api.on("session_start", () => {
      hinted = false;
    });
    api.on("tool_result", (event, context) => {
      const command = (event.input as { command?: unknown } | undefined)?.command;
      if (hinted || !["bash", "bg_run"].includes(event.toolName) || typeof command !== "string" || !settings().githubHint) return undefined;
      // The engine hands every message to the main session, which did not run the command of a sub-agent.
      if (context.session.id() !== api.context().session.id()) return undefined;
      const found = ghCommand(command);
      const skill = found && shared.hasService("skills") ? shared.service<SkillsService>("skills").list(context.cwd).find((item) => item.name === "github") : undefined;
      if (!found || !skill) return undefined;
      hinted = true;
      // Not part of the result: a model takes advice inside the output of a command for text someone planted there.
      context.session.sendMessage({ type: "github-hint", text: ghHint(found, dirname(skill.path)), display: false }, { deliverAs: "steer" });
      return undefined;
    });
    // A memory job may know a file from a search, which this rule cannot see. Its work is checked before it is kept.
    readBeforeEdit(api, () => settings().readBeforeEdit && !process.env[memoryRole]);
    api.on("tool_result", (event) => {
      const { redact, extraPatterns } = settings();
      if (!redact) return undefined;
      let total = 0;
      const content = event.content.map((part) => {
        if (part.type !== "text") return part;
        const { text, masked } = redactSecrets(part.text, extraPatterns);
        total += masked;
        return { ...part, text };
      });
      if (!total) return undefined;
      const last = content.findLast((part) => part.type === "text");
      if (last)
        last.text +=
          (last.text.endsWith("\n") ? "" : "\n") +
          "[numaru: masked " +
          total +
          " secret-shaped value(s)]";
      return { content };
    });
  },
};
