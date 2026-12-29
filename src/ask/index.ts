import { textResult, type FeatureModule } from "../contract.ts";
import { isRecord } from "../core/private-files.ts";

const short = { type: "string", minLength: 1, maxLength: 2000 };
const option = {
  type: "object",
  additionalProperties: false,
  required: ["label"],
  properties: { label: short, description: short },
};
const question = {
  type: "object",
  additionalProperties: false,
  required: ["question"],
  properties: {
    question: short,
    header: short,
    options: { type: "array", minItems: 2, maxItems: 6, items: option },
    allowFreeText: { type: "boolean" },
    multiSelect: { type: "boolean" },
  },
};
function validText(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length >= 1 &&
    value.length <= 2000 &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/u.test(value)
  );
}
function validQuestion(value: unknown): boolean {
  if (!isRecord(value) || !validText(value.question)) return false;
  if (
    Object.keys(value).some(
      (key) =>
        ![
          "question",
          "header",
          "options",
          "allowFreeText",
          "multiSelect",
        ].includes(key),
    )
  )
    return false;
  if (value.header !== undefined && !validText(value.header)) return false;
  for (const key of ["allowFreeText", "multiSelect"])
    if (value[key] !== undefined && typeof value[key] !== "boolean")
      return false;
  if (
    value.options !== undefined &&
    (!Array.isArray(value.options) ||
      value.options.length < 2 ||
      value.options.length > 6 ||
      !value.options.every(
        (entry) =>
          isRecord(entry) &&
          validText(entry.label) &&
          (entry.description === undefined || validText(entry.description)) &&
          Object.keys(entry).every((key) =>
            ["label", "description"].includes(key),
          ),
      ))
  )
    return false;
  return true;
}
interface Question {
  question: string;
  header?: string;
  options?: { label: string; description?: string }[];
  allowFreeText?: boolean;
  multiSelect?: boolean;
}

const approvalHeaders = ["approval", "authorize", "authorise", "승인", "권한"];
/** True when a question decides whether something may be done at all: by its header, or by an option that approves. */
export function asksApproval({ header, options }: Question): boolean {
  return (
    approvalHeaders.includes((header ?? "").trim().toLowerCase()) ||
    (options ?? []).some(({ label }) => /^(approve|authori[sz]e)(?![a-z])/i.test(label.trim()))
  );
}

export const ask: FeatureModule = {
  name: "ask",
  setup(api) {
    api.registerTool({
      name: "ask",
      description:
        "Ask 1 to 4 questions. Multiple choice questions repeat until Done; free text is allowed by default. Without a screen returns no answer immediately. Give a question that asks for permission the header Approval: without an answer the action is then forbidden, whatever `required` says.",
      parameters: {
        type: "object",
        additionalProperties: false,
        required: ["questions"],
        properties: {
          questions: {
            type: "array",
            minItems: 1,
            maxItems: 4,
            items: question,
          },
          required: { type: "boolean" },
        },
      },
      async execute(args, context) {
        if (
          Object.keys(args).some(
            (key) => !["questions", "required"].includes(key),
          ) ||
          (args.required !== undefined && typeof args.required !== "boolean") ||
          !Array.isArray(args.questions) ||
          args.questions.length < 1 ||
          args.questions.length > 4 ||
          !args.questions.every(validQuestion)
        )
          return textResult(
            "Invalid ask arguments: use 1 to 4 questions and 2 to 6 options when supplied.",
            undefined,
            true,
          );
        const questions = args.questions as unknown as Question[];
        // The call did not ask for an answer, but the question is one for approval: it needs one anyway.
        const gated = args.required !== true && questions.some(asksApproval);
        const required = args.required === true || gated;
        const marked = gated ? { gated: true } : {};
        const answers: { question: string; answers: string[] }[] = [];
        const noAnswer = () =>
          textResult(
            required
              ? "No answer. Do not take the action that depended on this answer."
              : "No answer. Take the safe default and say what you chose.",
            { answered: false, answers, ...marked },
            required,
          );
        if (!context.ui.hasUI) return noAnswer();
        for (const q of questions) {
          const selected: string[] = [];
          const remaining = (q.options ?? []).map((entry) => ({
            label: entry.label,
            display: entry.description
              ? `${entry.label}: ${entry.description}`
              : entry.label,
          }));
          const title = q.header ? `${q.header}: ${q.question}` : q.question;
          do {
            let answer: string | undefined;
            if (!q.options)
              answer =
                q.allowFreeText === false
                  ? undefined
                  : await context.ui.input(title);
            else {
              const choices = [
                ...remaining.map((entry) => entry.display),
                ...(q.allowFreeText === false ? [] : ["Type my own answer"]),
                ...(q.multiSelect ? ["Done"] : []),
              ];
              const chosen = await context.ui.select(title, choices);
              if (chosen === "Done" && q.multiSelect) break;
              if (chosen === "Type my own answer" && q.allowFreeText !== false)
                answer = await context.ui.input(title);
              else {
                const index = remaining.findIndex(
                  (entry) => entry.display === chosen,
                );
                if (index >= 0) answer = remaining.splice(index, 1)[0]!.label;
              }
            }
            if (!answer?.trim()) return noAnswer();
            selected.push(answer);
          } while (q.multiSelect && q.options);
          if (!selected.length) return noAnswer();
          answers.push({ question: q.question, answers: selected });
        }
        return textResult(
          answers
            .map((entry) => `${entry.question}: ${entry.answers.join(", ")}`)
            .join("\n"),
          { answered: true, answers, ...marked },
        );
      },
    });
  },
};
