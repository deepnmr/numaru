import { realpathSync } from "node:fs";
import { join } from "node:path";
import type { Api, Shared } from "../contract.ts";
import { textResult } from "../contract.ts";
import { ensurePrivateDir, writePrivateFile } from "../core/private-files.ts";
import type { GuardService } from "../services.ts";

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** Writes the conversation of this session to a private file of the project, with secrets masked. */
export function exportTool(api: Api, shared: Shared) {
  api.registerTool({
    name: "session_export",
    label: "Export session",
    description: "Write this session's conversation to .numaru/exports/ as HTML or Markdown, secrets masked, and return the path.",
    parameters: {
      type: "object",
      additionalProperties: false,
      properties: { format: { type: "string", enum: ["html", "markdown"] } },
    },
    async execute(args, context) {
      const hide = (text: string) => (shared.hasService("guard") ? shared.service<GuardService>("guard").redact(text).text : text);
      const messages = context.session.messages().filter((message) => message.text.trim() !== "");
      const title = context.session.name() ?? context.session.id() ?? "session";
      const who = (message: (typeof messages)[number]) => (message.role === "assistant" && message.model ? `assistant (${message.model.provider}/${message.model.id})` : message.role);
      const html = args.format !== "markdown";
      const body = html
        ? `<!doctype html><meta charset="utf-8"><title>${escape(title)}</title><style>body{font:15px/1.5 system-ui;max-width:52rem;margin:2rem auto;padding:0 1rem;color-scheme:light dark}h2{font-size:.85rem;opacity:.7;margin:1.5rem 0 .25rem}pre{white-space:pre-wrap;margin:0}</style><h1>${escape(title)}</h1>${messages.map((message) => `<h2>${escape(who(message))}</h2><pre>${escape(hide(message.text))}</pre>`).join("")}\n`
        : `# ${title}\n\n${messages.map((message) => `## ${who(message)}\n\n${hide(message.text)}\n`).join("\n")}`;
      const folder = ensurePrivateDir(join(ensurePrivateDir(join(realpathSync(context.cwd), ".numaru")), "exports"));
      const path = join(folder, `${(context.session.id() ?? "session").replace(/[^\w.-]/g, "_")}.${html ? "html" : "md"}`);
      writePrivateFile(path, body);
      return textResult(JSON.stringify({ path, messages: messages.length, bytes: Buffer.byteLength(body) }));
    },
  });
}
