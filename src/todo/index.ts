import { type Context, type FeatureModule, textResult } from "../contract.ts";
import { watchRefusals } from "../core/refusal.ts";
import type { TodoItem, TodoService, WaitingService } from "../services.ts";

const textSchema = { type: "string", minLength: 1, maxLength: 300 };
const itemsSchema = {
  type: "array",
  minItems: 1,
  maxItems: 200,
  items: textSchema,
};

function list(context: Context): TodoItem[] {
  return structuredClone(
    (context.session.entries.list("numaru:todo").at(-1)?.data ??
      []) as TodoItem[],
  );
}

function render(items: TodoItem[]): string {
  return [
    ...items.map(
      (item) =>
        `${item.id} [${item.state}] ${item.phase ? `${item.phase}: ` : ""}${item.text}`,
    ),
    `${items.filter((item) => item.state === "done").length}/${items.length} done/total`,
  ].join("\n");
}

function status(context: Context): void {
  const items = list(context);
  context.ui.setStatus(
    "todo",
    items.length === 0
      ? undefined
      : `${items.filter((item) => item.state === "done").length}/${items.length} ${items.find((item) => item.state === "doing")?.text ?? ""}`
          .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
          .trim(),
  );
}

function needItem(value: unknown): string {
  if (typeof value !== "string" || value === "")
    throw new Error("This operation needs item: an item id or its exact text.");
  return value;
}

function checkTexts(items: readonly string[]): void {
  if (
    items.length === 0 ||
    items.some(
      (text) =>
        typeof text !== "string" ||
        text.length < 1 ||
        text.length > 300 ||
        /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(text),
    )
  )
    throw new Error("Item texts must have 1..300 characters.");
}

export const todo: FeatureModule = {
  name: "todo",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        continue: { type: "boolean" },
        maxNudges: { type: "integer", minimum: 1, maximum: 20 },
        maxAutoTurns: { type: "integer", minimum: 1, maximum: 1000 },
      },
    },
    defaults: { continue: true, maxNudges: 3, maxAutoTurns: 100 },
  },
  setup(api, shared) {
    const save = (items: TodoItem[]): TodoItem[] => {
      for (const item of items) {
        checkTexts([item.text]);
        if (
          typeof item.phase !== "string" ||
          item.phase.length > 300 ||
          /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(item.phase)
        )
          throw new Error(
            "Phase must be plain text of at most 300 characters.",
          );
      }
      if (items.length > 200)
        throw new Error("A todo list can hold at most 200 items.");
      const context = api.context();
      context.session.entries.append("numaru:todo", items);
      status(context);
      return structuredClone(items);
    };
    const service: TodoService = {
      list: () => list(api.context()),
      open: () =>
        service
          .list()
          .filter((item) => item.state === "open" || item.state === "doing"),
      init(phases) {
        const items: TodoItem[] = [];
        for (const phase of phases) {
          checkTexts(phase.items);
          for (const text of phase.items)
            items.push({
              id: `t${items.length + 1}`,
              text,
              phase: phase.phase,
              state: "open",
            });
        }
        return save(items);
      },
      append(texts, phase = "") {
        checkTexts(texts);
        const items = service.list();
        for (const text of texts)
          items.push({
            id: `t${items.length + 1}`,
            text,
            phase,
            state: "open",
          });
        return save(items);
      },
      set(idOrText, state) {
        const items = service.list();
        const item = items.find(
          (entry) => entry.id === idOrText || entry.text === idOrText,
        );
        if (item === undefined)
          throw new Error(`Unknown todo item: ${idOrText}`);
        if (state === "doing")
          for (const other of items)
            if (other.state === "doing") other.state = "open";
        item.state = state;
        save(items);
        return structuredClone(item);
      },
    };
    shared.provide("todo", service);
    shared.promptSection("Todo", (context) => {
      const open = list(context).filter(
        (item) => item.state === "open" || item.state === "doing",
      );
      return open.length === 0 ? "" : render(open);
    });
    api.on("session_start", (_event, context) => {
      status(context);
      reset();
      return undefined;
    });
    api.registerTool({
      name: "todo",
      description:
        "Manage the session's work list. init needs phases, append needs items, start/done/drop need item (an id or the exact text). Write each item as one result that can be checked.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["op"],
        properties: {
          op: {
            type: "string",
            enum: ["init", "append", "start", "done", "drop", "view"],
          },
          phases: {
            type: "array",
            maxItems: 200,
            items: {
              type: "object",
              additionalProperties: false,
              required: ["phase", "items"],
              properties: { phase: textSchema, items: itemsSchema },
            },
          },
          items: itemsSchema,
          phase: textSchema,
          item: textSchema,
        },
      },
      async execute(args) {
        try {
          switch (args.op) {
            case "init":
              if (!Array.isArray(args.phases))
                throw new Error("init needs phases.");
              service.init(args.phases as { phase: string; items: string[] }[]);
              break;
            case "append":
              if (!Array.isArray(args.items))
                throw new Error("append needs items.");
              service.append(
                args.items as string[],
                args.phase as string | undefined,
              );
              break;
            case "start":
              service.set(needItem(args.item), "doing");
              break;
            case "done":
              service.set(needItem(args.item), "done");
              break;
            case "drop":
              service.set(needItem(args.item), "dropped");
              break;
            case "view":
              break;
            default:
              throw new Error(`Unknown todo operation: ${String(args.op)}`);
          }
          return textResult(render(service.list()), service.list());
        } catch (error) {
          return textResult(
            `${error instanceof Error ? error.message : String(error)}\n${render(service.list())}`,
            undefined,
            true,
          );
        }
      },
    });
    let previous = "";
    let nudges = 0;
    let notified = false;
    const refused = watchRefusals(api);
    let aborted = false;
    let automaticTurns = 0;
    function reset(): void {
      previous = "";
      nudges = 0;
      notified = false;
    }
    api.on("input", () => {
      aborted = false;
      automaticTurns = 0;
      reset();
      return undefined;
    });
    api.on("agent_settled", (event, context): undefined => {
      if (event.aborted) aborted = true;
      const settings = shared.settings<{
        continue: boolean;
        maxNudges: number;
        maxAutoTurns: number;
      }>("todo");
      if (
        aborted ||
        refused() ||
        (shared.hasService("ulw") &&
          shared.service<{ continues(): boolean }>("ulw").continues()) ||
        (shared.hasService("goal") &&
          shared
            .service<{ current(): { state: string } | undefined }>("goal")
            .current()?.state === "active") ||
        !settings.continue ||
        service.open().length === 0 ||
        shared.service<WaitingService>("waiting").pending().total !== 0
      )
        return;
      const signature = JSON.stringify(service.list());
      if (signature !== previous) {
        nudges = 0;
        notified = false;
      }
      if (
        nudges >= settings.maxNudges ||
        automaticTurns >= settings.maxAutoTurns
      ) {
        if (!notified)
          context.ui.notify(
            "Todo continuation stopped: no progress. Update the list or send a message to continue.",
            "warning",
          );
        notified = true;
        return;
      }
      previous = signature;
      nudges++;
      automaticTurns++;
      context.session.sendMessage(
        {
          type: "numaru:todo-continue",
          text: `Continue the open todo items:\n${service
            .open()
            .map((item) => `${item.id}: ${item.text}`)
            .join("\n")}`,
        },
        { triggerTurn: true },
      );
    });
  },
};
