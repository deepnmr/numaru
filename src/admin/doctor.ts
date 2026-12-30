import { launcherName, runLauncher } from "../core/launcher.ts";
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
import type { FeatureModule, ModelRef } from "../contract.ts";
import { isRecord, readJsonFile } from "../core/private-files.ts";
import { visibleForTerminal } from "../core/terminal-text.ts";
import { schemaProblems } from "../core/schema.ts";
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
    runLauncher(join(root, "libexec", launcherName("nmr")), args),
  find = findExecutable,
  extra = () => [],
  agentDir = join(root, "agent"),
}: {
  root: string;
  agentDir?: string;
  modules: readonly FeatureModule[];
  engine?: (args: string[]) => string;
  find?: (name: string) => string | undefined;
  /** Checks that only a running session can make. */
  extra?: () => Check[];
}): Check[] {
  const checks: Check[] = [];
  const add = (name: string, status: Check["status"], message: string) =>
    checks.push({ name, status, message });
  if (modules.some((module) => module.name === "admin"))
    try {
      const stamp = updateStamp(root);
      add(
        "update-check",
        stamp?.failure ? "WARN" : "OK",
        stamp
          ? `${stamp.checkedAt}: ${stamp.failure ?? (stamp.waiting ? "asked, no answer yet" : "last check succeeded")}`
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
    // The code tools run ast-grep by this name; sg is also the group command of shadow-utils on Linux.
    ["ast-grep", ["ast-grep"]],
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

/** One line for each check, whatever keys, names and paths of the user's files its message holds. */
export const renderChecks = (checks: readonly Check[]): string =>
  checks
    .map((check) => `${check.status} ${check.name}: ${visibleForTerminal(check.message)}`)
    .join("\n");
