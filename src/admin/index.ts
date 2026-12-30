import type { FeatureModule } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";
import type { MemoryHealthService } from "../services.ts";
import { doctor, renderChecks } from "./doctor.ts";
import { startUpdateCheck } from "./update-notice.ts";
import { changeTool } from "./change.ts";
import { exportTool } from "./export.ts";
import { type PromptSize, settingsTool } from "./settings.ts";

export const admin: FeatureModule = {
  name: "admin",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        updateCheck: { type: "boolean" },
        registry: { type: "string", minLength: 1, maxLength: 2048 },
      },
    },
    defaults: { updateCheck: true, registry: "https://registry.npmjs.org" },
  },
  setup(api, shared) {
    let prompt: PromptSize | undefined;
    // admin is set up last, so this hook sees the prompt as the other features left it.
    api.on("before_agent_start", (event) => {
      prompt = { chars: event.systemPrompt.length, at: new Date().toISOString() };
      return undefined;
    });
    const modules = async () => (await import("../features.ts")).features;
    settingsTool(api, shared, modules, () => prompt);
    changeTool(api, shared, modules);
    exportTool(api, shared);
    let totals = { answers: 0, input: 0, output: 0 };
    const restore = () => {
      totals = { answers: 0, input: 0, output: 0 };
      for (const entry of api.context().session.entries.list("numaru:usage")) {
        if (!isRecord(entry.data)) continue;
        const data = entry.data;
        if (typeof data.input === "number" && typeof data.output === "number") {
          totals.answers++;
          totals.input += data.input;
          totals.output += data.output;
        }
      }
    };
    let asking: Promise<void> | undefined;
    let open = false;
    api.on("session_start", (_event, context) => {
      restore();
      open = true;
      asking = startUpdateCheck(api, shared, context, () => open);
    });
    // The question is bounded by its own timeout; waiting for it keeps a short run from losing the day's answer.
    api.on("session_shutdown", async () => {
      open = false;
      await asking;
    });
    api.on("message_end", (event, context) => {
      if (event.message.role !== "assistant" || !event.message.usage) return;
      const { input, output, cacheRead = 0, cacheWrite = 0, cost } = event.message.usage;
      totals.answers++;
      totals.input += input;
      totals.output += output;
      context.session.entries.append("numaru:usage", { input, output, cacheRead, cacheWrite, cost: cost?.total ?? 0 });
    });
    api.registerCommand("usage", {
      description: "Show this session's answers and token usage.",
      run(_args, context) {
        context.ui.notify(
          `${totals.answers} answers; input ${totals.input} tokens; output ${totals.output} tokens`,
        );
      },
    });
    api.registerCommand("doctor", {
      description: "Check the installation and configuration.",
      async run(_args, context) {
        const { features } = await import("../features.ts");
        const checks = doctor({
          root: shared.configRoot(),
          agentDir: shared.agentDir(),
          modules: features,
          extra: () => (shared.hasService("memoryHealth") ? shared.service<MemoryHealthService>("memoryHealth").checks() : []),
          engine: (args) =>
            args[0] === "--version"
              ? `${api.engine.displayName} ${api.engine.version}`
              : JSON.stringify({
                  layers: [
                    {
                      name: api.layer.name,
                      state: api.diagnostics().length ? "refused" : "mounted",
                    },
                  ],
                }),
        });
        context.ui.notify(
          renderChecks(checks),
          checks.some((check) => check.status === "FAIL") ? "error" : "info",
        );
      },
    });
  },
};
