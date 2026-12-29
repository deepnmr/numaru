// A line that names the newest model of a family follows the family: a provider that serves a newer member gets that
// one, and the written model is the floor. Older members written on purpose stay as they are.
import type { ModelRef } from "../contract.ts";

/** The newest member of each family today, and the shape of its released names: no preview, beta or date. */
const families: readonly { newest: string; shape: RegExp }[] = [
  { newest: "claude-opus-5-6", shape: /^claude-opus-(\d{1,2})(?:[.-](\d{1,2}))?$/ },
  { newest: "claude-sonnet-5-5", shape: /^claude-sonnet-(\d{1,2})(?:[.-](\d{1,2}))?$/ },
  { newest: "claude-haiku-5-5", shape: /^claude-haiku-(\d{1,2})(?:[.-](\d{1,2}))?$/ },
  { newest: "claude-fable-5-2", shape: /^claude-fable-(\d{1,2})(?:[.-](\d{1,2}))?$/ },
  { newest: "gpt-6.3-astra", shape: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-astra$/ },
  { newest: "gpt-6.2-sol", shape: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-sol$/ },
  { newest: "gpt-6.2-sol-fast", shape: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-sol-fast$/ },
  { newest: "gpt-6-luna-fast", shape: /^gpt-(\d{1,2})(?:\.(\d{1,2}))?-luna-fast$/ },
  { newest: "glm-5.3", shape: /^glm-(\d{1,2})(?:\.(\d{1,2}))?$/ },
  { newest: "glm-5.3-flash", shape: /^glm-(\d{1,2})(?:\.(\d{1,2}))?-flash$/ },
  { newest: "kimi-k3.1-pro", shape: /^(?:kimi-)?k(\d{1,2})(?:\.(\d{1,2}))?-pro$/ },
  { newest: "gemini-4-argon", shape: /^gemini-(\d{1,2})(?:\.(\d{1,2}))?-argon$/ },
];

const bare = (id: string) => id.slice(id.lastIndexOf("/") + 1).toLowerCase();
function version(shape: RegExp, id: string): [number, number] | undefined {
  const match = shape.exec(bare(id));
  return match ? [Number(match[1]), Number(match[2] ?? 0)] : undefined;
}
const compare = (a: readonly number[], b: readonly number[]) => a[0]! - b[0]! || a[1]! - b[1]!;

/** The newest member of the family of `model` among `offered`, never older than `model`; undefined for any other model. */
export function newestOfFamily(model: string, offered: readonly ModelRef[]): ModelRef | undefined {
  const family = families.find(({ newest }) => newest === bare(model));
  const floor = family && version(family.shape, model);
  if (!family || !floor) return undefined;
  let best: { model: ModelRef; at: [number, number] } | undefined;
  for (const item of offered) {
    const at = version(family.shape, item.id);
    if (at && compare(at, floor) >= 0 && (!best || compare(at, best.at) > 0)) best = { model: item, at };
  }
  return best?.model;
}
