import { isRecord } from "../core/private-files.ts";
type Rule = {
  type: string;
  enum?: readonly string[];
  minLength?: number;
  maxLength?: number;
  minimum?: number;
  maximum?: number;
  properties?: Record<string, Rule>;
  required?: string[];
  additionalProperties?: false;
  items?: Rule;
  minItems?: number;
  maxItems?: number;
};
export const str = (maxLength = 256, minLength = 1): Rule => ({
  type: "string",
  minLength,
  maxLength,
});
export const qty = (maximum = 65536, minimum = 0, type = "integer"): Rule => ({
  type,
  minimum,
  maximum,
});
export const one = (...values: string[]): Rule => ({ ...str(), enum: values });
export const array = (items: Rule, maxItems = 32, minItems = 0): Rule => ({
  type: "array",
  items,
  minItems,
  maxItems,
});
export const obj = (
  properties: Record<string, Rule>,
  optional: string[] = [],
): Rule => ({
  type: "object",
  properties,
  required: Object.keys(properties).filter((k) => !optional.includes(k)),
  additionalProperties: false,
});
export function valid(rule: Rule, v: unknown): boolean {
  if (rule.type === "object")
    return (
      isRecord(v) &&
      rule.required!.every((k) => Object.hasOwn(v, k)) &&
      Object.entries(v).every(
        ([k, val]) =>
          Object.hasOwn(rule.properties!, k) &&
          valid(rule.properties![k]!, val),
      )
    );
  if (rule.type === "array")
    return (
      Array.isArray(v) &&
      v.length >= rule.minItems! &&
      v.length <= rule.maxItems! &&
      v.every((x) => valid(rule.items!, x))
    );
  if (rule.type === "boolean") return typeof v === "boolean";
  if (rule.type === "string")
    return (
      typeof v === "string" &&
      v.length >= rule.minLength! &&
      v.length <= rule.maxLength! &&
      !v.includes("\0") &&
      (!rule.enum || rule.enum.includes(v))
    );
  return (
    typeof v === "number" &&
    Number.isFinite(v) &&
    v >= rule.minimum! &&
    v <= rule.maximum! &&
    (rule.type === "number" || Number.isSafeInteger(v))
  );
}
export const mutations = [
  "press",
  "toggle",
  "raise",
  "focus",
  "menu",
  "type",
  "set",
  "chord",
  "click",
  "drag",
  "scroll",
  "action",
] as const;
export const actions = [
  "status",
  "close",
  "list",
  "tree",
  "locate",
  "menus",
  "capture",
  "wait",
  "open",
  ...mutations,
] as const;
export type Action = (typeof actions)[number];
export const id = str(),
  route = one("foreground", "background"),
  coord = qty(65536, -65536, "number"),
  point = obj({ frame: id, x: qty(), y: qty() }),
  target = obj({ kind: one("window", "display"), key: id }),
  crop = obj({ x: qty(), y: qty(), w: qty(65536, 1), h: qty(65536, 1) });
const delta = qty(1000, -1000),
  names = array(str(), 12, 1);
export const empty = obj({});
export const params: Record<(typeof mutations)[number], Rule> = {
  press: empty,
  toggle: empty,
  raise: empty,
  focus: empty,
  menu: obj({ path: names }),
  set: obj({ text: str(2048, 0) }),
  type: obj({ text: str(2048) }),
  chord: obj({ keys: array(str(20), 4, 1) }),
  click: obj({ point, count: qty(2, 1), button: one("left", "middle", "right") }, ["count", "button"]),
  scroll: obj({ dx: delta, dy: delta, point }, ["point"]),
  drag: obj({ from: point, to: point }),
  action: obj({ name: str(64) }),
};
/** The longest a wait may last, also for a quiet window. */
export const longestWait = 120000;
export const queries = {
  status: empty,
  close: empty,
  list: obj({ kind: one("apps", "windows", "displays"), app: id }, ["app"]),
  tree: obj({ win: id, maxNodes: qty(500, 1), query: str(256), since: id }, ["maxNodes", "query", "since"]),
  locate: obj({ win: id, gen: id, point }),
  menus: obj({ win: id }),
  capture: obj({ target, crop, maxPx: qty(4096, 1) }, ["crop", "maxPx"]),
  wait: obj(
    {
      win: id,
      role: id,
      name: id,
      state: one("present", "absent", "focused", "selected", "enabled", "quiet"),
      quietMs: qty(longestWait, 0),
      timeoutMs: qty(longestWait, 1),
    },
    ["role", "name", "quietMs", "timeoutMs"],
  ),
  open: obj({ name: str(256), window: id }, ["window"]),
};
const common = { win: id, gen: id, ref: id, route };
const fields = Object.assign(
  {},
  ...Object.values(queries).map((x) => x.properties),
  common,
  {
    params: obj(
      Object.assign({}, ...Object.values(params).map((x) => x.properties)),
      ["keys", "path", "text", "dx", "dy", "from", "to", "point", "count", "button", "name"],
    ),
  },
) as Record<string, Rule>;
export const parameters = obj({
  action: one(...actions),
  args: obj(fields, Object.keys(fields)),
});
export function parse(input: Record<string, unknown>) {
  if (!valid(parameters, input)) return undefined;
  const action = input.action as Action,
    args = input.args as Record<string, unknown>;
  const rule = Object.hasOwn(queries, action)
    ? queries[action as keyof typeof queries]
    : obj({ ...common, params: params[action as keyof typeof params] }, [
        "route",
      ]);
  return valid(rule, args) ? { action, args } : undefined;
}
