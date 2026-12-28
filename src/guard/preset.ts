import { join } from "node:path";
import {
  isRecord,
  readJsonFile,
  writePrivateFile,
} from "../core/private-files.ts";
import { permissions, privatePaths, type Rule } from "./shell-rules.ts";

const destructive = [
  "rm -*r*",
  "rm -*R*",
  "rm -*f*",
  "rm --recursive*",
  "rm --force*",
  "rmdir *",
  "mkfs*",
  "fdisk *",
  "diskutil erase*",
  "diskutil partition*",
  "dd *of=*",
  "git *push *--force*",
  "git *push *-f*",
  "git *push *+*",
  "git *push *--mirror*",
  "curl *|*sh*",
  "wget *|*sh*",
  "sudo",
  "sudo *",
];

export function presetRules(): Rule[] {
  return [
    ...privatePaths.flatMap((match) =>
      ["read", "edit", "write", "grep", "find", "ls"].map(
        (tool): Rule => ({ tool, match, action: "deny" }),
      ),
    ),
    ...destructive.map((match): Rule => ({
      tool: "bash",
      match,
      action: "ask",
    })),
  ];
}

interface Location {
  agentDir: string;
}

function inspect({ agentDir }: Location) {
  const path = join(agentDir, "engine.json");
  const raw = readJsonFile(path);
  const config = raw === undefined ? {} : raw;
  if (!isRecord(config))
    throw new Error("Expected a settings object in " + path);
  const layers = config.layers === undefined ? {} : config.layers;
  if (!isRecord(layers)) throw new Error("Invalid layers in " + path);
  const required: unknown =
    layers.required === undefined ? [] : layers.required;
  if (
    !Array.isArray(required) ||
    !required.every((name: unknown): name is string => typeof name === "string")
  )
    throw new Error("Invalid layers.required in " + path);
  const { rules } = permissions(config);
  const present: Rule[] = [];
  const missing: Rule[] = [];
  // A user-authored rule with the same three fields already provides the policy.
  // Never annotate rules: extra keys invalidate them in the engine.
  for (const rule of presetRules()) {
    const found = rules.some(
      (r) =>
        r.tool === rule.tool &&
        r.action === rule.action &&
        r.match === rule.match,
    );
    (found ? present : missing).push(rule);
  }
  return { path, config, layers, required, rules, present, missing };
}

export function presetStatus(location: Location) {
  const { present, missing, required } = inspect(location);
  return { present, missing, required: required.includes("numaru") };
}

export function installPreset(location: Location) {
  const { path, config, layers, required, rules, missing } = inspect(location);
  const existing = isRecord(config.permissions) ? config.permissions : {};
  const merged = {
    ...config,
    permissions: { ...existing, rules: [...rules, ...missing] },
    layers: { ...layers, required: [...new Set([...required, "numaru"])] },
  };
  writePrivateFile(path, JSON.stringify(merged, null, 2) + "\n");
  return { path, added: missing.length };
}
