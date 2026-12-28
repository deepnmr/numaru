import { execFileSync } from "node:child_process";
import {
  accessSync,
  constants,
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  statSync,
} from "node:fs";
import { delimiter, join, isAbsolute } from "node:path";
import type { FeatureModule, JsonSchema, ModelRef } from "../contract.ts";
import { isRecord, readJsonFile } from "../core/private-files.ts";
import { presetStatus } from "../guard/preset.ts";
import { composeSettings, applyDisabled } from "../shared.ts";
import { models } from "../models/index.ts";
import type { ModelsService } from "../services.ts";
import { updateStamp } from "./update-notice.ts";

export interface Check {
  name: string;
  status: "OK" | "WARN" | "FAIL";
  message: string;
}
export function findExecutable(
  name: string,
  path = process.env.PATH ?? "",
): string | undefined {
  for (const dir of path.split(delimiter)) {
    if (!isAbsolute(dir)) continue;
    const file = join(dir, name);
    try {
      accessSync(file, constants.X_OK);
      // statSync follows links: tools installed by package managers are usually links into their own folder.
      if (statSync(file).isFile()) return file;
    } catch {
      /* Not on this path entry. */
    }
  }
  return undefined;
}

export function schemaProblems(
  value: unknown,
  schema: JsonSchema,
  key = "$",
): string[] {
  const issues: string[] = [];
  const type = schema.type;
  const valid =
    type === undefined ||
    (type === "object"
      ? isRecord(value)
      : type === "array"
        ? Array.isArray(value)
        : type === "integer"
          ? typeof value === "number" && Number.isInteger(value)
          : typeof value === type);
  if (!valid) return [`${key}: expected ${String(type)}`];
  if (Array.isArray(schema.enum) && !schema.enum.includes(value))
    issues.push(`${key}: invalid value`);
  if (typeof value === "number") {
    if (typeof schema.minimum === "number" && value < schema.minimum)
      issues.push(`${key}: below minimum`);
    if (typeof schema.maximum === "number" && value > schema.maximum)
      issues.push(`${key}: above maximum`);
  }
  if (typeof value === "string") {
    if (typeof schema.minLength === "number" && value.length < schema.minLength)
      issues.push(`${key}: too short`);
    if (typeof schema.maxLength === "number" && value.length > schema.maxLength)
      issues.push(`${key}: too long`);
    if (
      typeof schema.pattern === "string" &&
      !new RegExp(schema.pattern).test(value)
    )
      issues.push(`${key}: invalid format`);
  }
  if (Array.isArray(value)) {
    if (typeof schema.maxItems === "number" && value.length > schema.maxItems)
      issues.push(`${key}: too many items`);
    if (typeof schema.minItems === "number" && value.length < schema.minItems)
      issues.push(`${key}: too few items`);
    if (isRecord(schema.items))
      value.forEach((item, index) =>
        issues.push(
          ...schemaProblems(
            item,
            schema.items as JsonSchema,
            `${key}[${index}]`,
          ),
        ),
      );
  }
  if (isRecord(value)) {
    const properties = isRecord(schema.properties) ? schema.properties : {};
    if (Array.isArray(schema.required))
      for (const name of schema.required)
        if (typeof name === "string" && !Object.hasOwn(value, name))
          issues.push(`${key}.${name}: required`);
    for (const [name, entry] of Object.entries(value)) {
      const rule = Object.hasOwn(properties, name)
        ? properties[name]
        : schema.additionalProperties;
      if (rule === false) issues.push(`${key}.${name}: unknown key`);
      else if (isRecord(rule))
        issues.push(...schemaProblems(entry, rule, `${key}.${name}`));
    }
  }
  return issues;
}

export function memoryProblems(root: string): string[] {
  const issues: string[] = [];
  function walk(path: string) {
    const info = lstatSync(path);
    if (info.isSymbolicLink()) {
      issues.push(`${path}: link is forbidden`);
      return;
    }
    if ((info.mode & 0o777) !== (info.isDirectory() ? 0o700 : 0o600))
      issues.push(
        `${path}: expected mode ${info.isDirectory() ? "0700" : "0600"}`,
      );
    if (info.isDirectory())
      for (const name of readdirSync(path)) walk(join(path, name));
    else if (!info.isFile() || info.size > 1024 * 1024)
      issues.push(`${path}: expected a regular memory file under 1 MiB`);
    else if (
      !path.endsWith(".md") ||
      !/^---\nname: .+\ndescription: .+\nupdatedAt: .+\n---\n/.test(
        readFileSync(path, "utf8"),
      )
    )
      issues.push(`${path}: invalid memory format`);
  }
  // Notes of versions before the git repositories. They stay where they are.
  for (const name of ["global", "projects"]) if (existsSync(join(root, name))) walk(join(root, name));
  /** Files of a repository may hold anything, but nobody else may read them and none may lead elsewhere. */
  function closed(path: string) {
    for (const name of readdirSync(path)) {
      if (name === ".git") continue;
      const file = join(path, name);
      const info = lstatSync(file);
      if (info.isSymbolicLink()) issues.push(`${file}: link is forbidden`);
      else if ((info.mode & 0o077) !== 0) issues.push(`${file}: others can read it`);
      else if (info.isDirectory()) closed(file);
    }
  }
  const identities = join(root, "agents");
  if (existsSync(identities))
    for (const name of readdirSync(identities)) {
      const dir = join(identities, name);
      const info = lstatSync(dir);
      if (info.isSymbolicLink()) issues.push(`${dir}: link is forbidden`);
      else if ((info.mode & 0o077) !== 0) issues.push(`${dir}: expected mode 0700`);
      else if (existsSync(join(dir, "repo"))) {
        if (!existsSync(join(dir, "repo", ".git"))) issues.push(`${dir}/repo: is not a git repository`);
        closed(join(dir, "repo"));
      }
    }
  return issues;
}

export function doctor({
  root,
  modules,
  engine = (args) =>
    execFileSync(join(root, "libexec/nmr"), args, {
      encoding: "utf8",
      env: process.env,
    }),
  find = findExecutable,
  extra = () => [],
}: {
  root: string;
  modules: readonly FeatureModule[];
  engine?: (args: string[]) => string;
  find?: (name: string) => string | undefined;
  /** Checks that only a running session can make. */
  extra?: () => Check[];
}): Check[] {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], message: string) =>
    checks.push({ name, status, message });
  const agentDir = join(root, "agent");
  if (modules.some((module) => module.name === "admin"))
    try {
      const stamp = updateStamp(root);
      add(
        "update-check",
        stamp?.failure ? "WARN" : "OK",
        stamp
          ? `${stamp.checkedAt}: ${stamp.failure ?? "last check succeeded"}`
          : "not checked yet",
      );
    } catch (error) {
      add("update-check", "WARN", String(error));
    }
  function check(name: string, run: () => void) {
    try {
      run();
    } catch (error) {
      add(name, "FAIL", error instanceof Error ? error.message : String(error));
    }
  }
  check("engine", () => add("engine", "OK", engine(["--version"]).trim()));
  check("layers", () => {
    const state: unknown = JSON.parse(engine(["layers", "--json"]));
    if (!isRecord(state) || !Array.isArray(state.layers))
      throw new Error("Invalid layer status");
    const failed = state.layers.filter(
      (layer: unknown) =>
        isRecord(layer) && !["ready", "mounted"].includes(String(layer.state)),
    );
    const lines = state.layers.map((layer: unknown) =>
      isRecord(layer)
        ? `${String(layer.name)}${typeof layer.version === "string" ? ` ${layer.version}` : ""} (${String(layer.state)}${typeof layer.code === "string" ? `, ${layer.code}` : ""})`
        : "unreadable layer record",
    );
    add("layers", failed.length ? "FAIL" : "OK", lines.join("; "));
  });
  let stored: Record<string, unknown> = {};
  const settingsPath = join(agentDir, "layer-data/numaru/settings.json");
  check("settings", () => {
    const value = readJsonFile(settingsPath) ?? {};
    const issues = schemaProblems(value, composeSettings(modules).schema);
    if (isRecord(value)) stored = value;
    add(
      "settings",
      issues.length ? "FAIL" : "OK",
      `${settingsPath}: ${issues.join("; ") || "valid"}`,
    );
  });
  const featureState = applyDisabled(modules, stored.disabled);
  add(
    "features",
    featureState.unknown.length ? "FAIL" : "OK",
    `on: ${featureState.active.map((module) => module.name).join(", ")}; off: ${featureState.off.join(", ") || "none"}${featureState.unknown.length ? `; disabled: unknown ${featureState.unknown.join(", ")}` : ""}`,
  );
  const known: ModelRef[] = [];
  check("models", () => {
    const value = readJsonFile(join(agentDir, "models.json")) ?? {};
    if (
      !isRecord(value) ||
      (value.providers !== undefined && !isRecord(value.providers))
    )
      throw new Error(`${join(agentDir, "models.json")}: invalid providers`);
    if (isRecord(value.providers))
      for (const [provider, item] of Object.entries(value.providers))
        if (isRecord(item) && Array.isArray(item.models))
          for (const model of item.models)
            if (isRecord(model) && typeof model.id === "string")
              known.push({ provider, id: model.id });
    add("models", known.length ? "OK" : "WARN", `${known.length} models`);
  });
  // Reuse the models service's own configuration diagnostics without starting a session.
  let service: ModelsService | undefined;
  models.setup(
    { registerCommand: () => {}, on: () => () => {} } as unknown as Parameters<
      typeof models.setup
    >[0],
    {
      settings: () => ({
        ...models.settings?.defaults,
        ...(isRecord(stored.models) ? stored.models : {}),
      }),
      provide: (_name: string, value: object) => {
        service = value as ModelsService;
      },
    } as unknown as Parameters<typeof models.setup>[1],
  );
  const problems = service?.problems(known) ?? [];
  add(
    "model-settings",
    problems.length ? "FAIL" : "OK",
    problems
      .map((problem) => `${settingsPath}: ${problem.key}: ${problem.message}`)
      .join("; ") || "valid",
  );
  for (const [name, commands] of [
    ["opencodex", ["ocx"]],
    [
      "language-servers",
      [
        "typescript-language-server",
        "pyright-langserver",
        "gopls",
        "rust-analyzer",
      ],
    ],
    ["ast-grep", ["ast-grep", "sg"]],
  ] as const) {
    const found = commands.filter((command) => find(command));
    add(
      name,
      found.length ? "OK" : "WARN",
      found.join(", ") || `not found: ${commands.join(", ")}`,
    );
  }
  check("mcp", () => {
    const value = readJsonFile(join(agentDir, "mcp.json")) ?? {};
    if (
      !isRecord(value) ||
      (value.mcpServers !== undefined && !isRecord(value.mcpServers))
    )
      throw new Error(`${join(agentDir, "mcp.json")}: invalid mcpServers`);
    const names = Object.keys(
      isRecord(value.mcpServers) ? value.mcpServers : {},
    );
    add("mcp", "OK", `${names.length} servers: ${names.join(", ") || "none"}`);
  });
  check("permissions", () => {
    const preset = presetStatus({ agentDir });
    add(
      "permissions",
      preset.required && !preset.missing.length ? "OK" : "WARN",
      `${preset.missing.length} preset rules missing; numaru required: ${preset.required}`,
    );
  });
  check("memory", () => {
    const issues = memoryProblems(join(root, "memory"));
    add(
      "memory",
      issues.length ? "FAIL" : "OK",
      issues.join("; ") || "format and modes valid (or no notes yet)",
    );
    if (existsSync(join(root, "memory", "agents")) && !find("git")) add("memory-git", "FAIL", "memory needs git, and git was not found");
  });
  check("memory-state", () => checks.push(...extra()));
  return checks;
}

export const renderChecks = (checks: readonly Check[]): string =>
  checks
    .map((check) => `${check.status} ${check.name}: ${check.message}`)
    .join("\n");
