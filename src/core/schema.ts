import type { JsonSchema } from "../contract.ts";
import { isRecord } from "./private-files.ts";

/** The words of a schema this module checks. A settings schema with any other word would pass here unchecked. */
export const checkedWords: readonly string[] = [
  "type", "enum", "minimum", "maximum", "minLength", "maxLength", "pattern", "minItems", "maxItems", "uniqueItems",
  "items", "properties", "additionalProperties", "required",
];

export interface Repaired {
  /** The value without the parts that break the schema; undefined when nothing usable is left. */
  value: unknown;
  problems: string[];
}

const hasType = (value: unknown, type: unknown) => {
  if (type === undefined) return true;
  if (type === "object") return isRecord(value);
  if (type === "array") return Array.isArray(value);
  if (type === "integer") return Number.isInteger(value);
  return typeof value === type;
};

function scalarProblems(value: unknown, schema: JsonSchema): string[] {
  const { minimum, maximum, minLength, maxLength, pattern } = schema;
  const found: string[] = [];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value)) found.push("invalid value");
  if (typeof value === "number") {
    if (typeof minimum === "number" && value < minimum) found.push("below minimum");
    if (typeof maximum === "number" && value > maximum) found.push("above maximum");
  }
  if (typeof value === "string") {
    if (typeof minLength === "number" && value.length < minLength) found.push("too short");
    if (typeof maxLength === "number" && value.length > maxLength) found.push("too long");
    if (typeof pattern === "string" && !new RegExp(pattern).test(value)) found.push("invalid format");
  }
  return found;
}

function repairList(list: readonly unknown[], schema: JsonSchema, key: string): Repaired {
  const problems: string[] = [];
  const { minItems, maxItems, items } = schema;
  if (typeof maxItems === "number" && list.length > maxItems) problems.push(`${key}: too many items`);
  if (typeof minItems === "number" && list.length < minItems) problems.push(`${key}: too few items`);
  let kept = [...list];
  if (isRecord(items))
    kept = list.flatMap((item, index) => {
      const part = repair(item, items, `${key}[${index}]`);
      problems.push(...part.problems);
      return part.value === undefined ? [] : [part.value];
    });
  if (schema.uniqueItems === true) {
    const seen = new Set(kept.map((item) => JSON.stringify(item)));
    if (seen.size < kept.length) problems.push(`${key}: repeated items`);
    kept = [...seen].map((item) => JSON.parse(item) as unknown);
  }
  if (typeof maxItems === "number") kept = kept.slice(0, maxItems);
  return { value: typeof minItems === "number" && kept.length < minItems ? undefined : kept, problems };
}

function repairRecord(record: Record<string, unknown>, schema: JsonSchema, key: string): Repaired {
  const problems: string[] = [];
  const properties = isRecord(schema.properties) ? schema.properties : {};
  const required = Array.isArray(schema.required) ? schema.required.map(String) : [];
  for (const name of required) if (!Object.hasOwn(record, name)) problems.push(`${key}.${name}: required`);
  const kept: [string, unknown][] = [];
  for (const [name, entry] of Object.entries(record)) {
    const rule = Object.hasOwn(properties, name) ? properties[name] : schema.additionalProperties;
    if (rule === false) problems.push(`${key}.${name}: unknown key`);
    else if (isRecord(rule)) {
      const part = repair(entry, rule, `${key}.${name}`);
      problems.push(...part.problems);
      if (part.value !== undefined) kept.push([name, part.value]);
    } else kept.push([name, entry]);
  }
  const value = Object.fromEntries(kept);
  const emptied = kept.length === 0 && Object.keys(record).length > 0;
  return { value: emptied || required.some((name) => !Object.hasOwn(value, name)) ? undefined : value, problems };
}

/** Checks a value and leaves out the smallest parts that break the schema: one entry of a list, one key. */
export function repair(value: unknown, schema: JsonSchema, key = "$"): Repaired {
  if (!hasType(value, schema.type)) return { value: undefined, problems: [`${key}: expected ${String(schema.type)}`] };
  const wrong = scalarProblems(value, schema);
  if (wrong.length > 0) return { value: undefined, problems: wrong.map((problem) => `${key}: ${problem}`) };
  if (Array.isArray(value)) return repairList(value, schema, key);
  if (isRecord(value)) return repairRecord(value, schema, key);
  return { value, problems: [] };
}

export const schemaProblems = (value: unknown, schema: JsonSchema, key?: string): string[] => repair(value, schema, key).problems;
