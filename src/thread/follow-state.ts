import { redactSecrets } from "../core/secrets.ts";
import type { Info } from "./endpoint.ts";

const mask = (text: string) => redactSecrets(text).text;
const nullable = (text: string | null) => text === null ? null : mask(text);

export function maskQuestions(questions: Readonly<Info["waiting"]>): Info["waiting"] {
  return questions.map((question) => ({
    ...question,
    title: mask(question.title),
    ...(question.options ? { options: question.options.map(mask) } : {}),
    ...(question.placeholder === undefined ? {} : { placeholder: mask(question.placeholder) }),
  }));
}

/** Only mask display fields; followers use the original IDs to route requests. */
export function maskState(state: Info): Info {
  return {
    ...state,
    name: nullable(state.name),
    cwd: mask(state.cwd),
    file: nullable(state.file),
    model: nullable(state.model),
    thinking: mask(state.thinking),
    waiting: maskQuestions(state.waiting),
  };
}
