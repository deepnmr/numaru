import type { ModelRef } from "../contract.ts";
import type { ChainModel } from "../services.ts";

export const levels = ["off", "minimal", "low", "medium", "high", "xhigh", "max"];
const tiers = ["auto", "flex", "priority", "ultrafast"];

/** Takes a thinking level and a service tier, in any order, off the end of a model name. Any other ending belongs to the name. */
export function splitEndings(text: string): { name: string; level: string | undefined } {
  let name = text;
  let level: string | undefined;
  let tier = false;
  for (;;) {
    const cut = name.lastIndexOf(":");
    const ending = name.slice(cut + 1);
    if (cut <= 0) break;
    if (level === undefined && levels.includes(ending)) level = ending;
    else if (!tier && tiers.includes(ending)) tier = true;
    else break;
    name = name.slice(0, cut);
  }
  return { name, level };
}

export function parseModel(value: unknown): ModelRef | undefined {
  if (
    typeof value !== "string" ||
    !/^[A-Za-z0-9_.-]+\/[^\s/][^\s]*$/.test(value)
  )
    return undefined;
  const slash = value.indexOf("/");
  return { provider: value.slice(0, slash), id: value.slice(slash + 1) };
}

/** An entry of a model list, `provider/model` or `provider/model:level`. A name among `known` is taken as it stands. */
export function parseEntry(value: unknown, known: readonly ModelRef[] = []): ChainModel | undefined {
  const whole = parseModel(value);
  if (!whole || known.some((item) => item.provider === whole.provider && item.id === whole.id)) return whole;
  const { name, level } = splitEndings(String(value));
  const model = parseModel(name);
  return model && level ? { ...model, level } : model;
}
