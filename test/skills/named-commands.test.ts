import { expect, test } from "bun:test";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { features } from "../../src/features.ts";
import { createFake } from "../support/fake-api.ts";

const repo = fileURLToPath(new URL("../../", import.meta.url));
const bundled = join(repo, "skills");

// The engine's own commands: core/slash-commands.js and its built-in mcp and llama extensions, engine 2026.12.29-2.
const engine = ["settings", "model", "tree", "thinking", "scoped-models", "export", "import", "share", "bug", "copy", "name", "session", "changelog", "hotkeys", "fork", "clone", "trust", "login", "logout", "new", "compact", "resume", "reload", "quit", "mcp", "llama"];
// These references write URL routes and folders of other programs (`/docs`, `/tmp`) the same way, so only their /skill: forms are read.
const routesAndFolders = ["programming/references", "debugging/references/runtimes", "ultimate-browsing/references"];
// The start of a code span that begins with a command: `/ulw-plan`, `/dag saved`.
const command = /(?:^|[\s(|"'>])`\/([a-z][a-z0-9-]*)(?=[\s`])/gm;
const skillForm = /\/skill:([a-z][a-z0-9-]*)/g;

const walk = (folder: string): string[] =>
  readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    return statSync(path).isDirectory() ? walk(path) : path.endsWith(".md") ? [path] : [];
  });
const texts = walk(bundled);

function layerCommands() {
  const fake = createFake(...features);
  const names = new Set(fake.commands.keys());
  fake.dispose();
  // Commands of a feature that is off by default (screen) are found in the source.
  for (const file of source(join(repo, "src"))) for (const hit of readFileSync(file, "utf8").matchAll(/registerCommand\(\s*"([a-z][a-z0-9-]*)"/g)) names.add(hit[1]!);
  return names;
}
const source = (folder: string): string[] =>
  readdirSync(folder).flatMap((entry) => {
    const path = join(folder, entry);
    return statSync(path).isDirectory() ? source(path) : path.endsWith(".ts") ? [path] : [];
  });

const known = new Set([...layerCommands(), ...engine]);
const skillNames = new Set([...readdirSync(bundled).filter((name) => statSync(join(bundled, name)).isDirectory()), "git-master"]);

function named(file: string) {
  const text = readFileSync(file, "utf8");
  const where = relative(bundled, file);
  const commands = routesAndFolders.some((part) => where.startsWith(part)) ? [] : [...text.matchAll(command)].map((hit) => hit[1]!);
  return { where, commands, skills: [...text.matchAll(skillForm)].map((hit) => hit[1]!) };
}

test("every /command a skill names exists in numaru or in the engine", () => {
  const missing = texts.flatMap((file) => {
    const { where, commands, skills } = named(file);
    return [...commands.filter((name) => !known.has(name)).map((name) => `${where}: /${name}`), ...skills.filter((name) => !skillNames.has(name)).map((name) => `${where}: /skill:${name}`)];
  });
  expect(missing).toEqual([]);
});

test("the lists the check compares are not empty", () => {
  for (const name of ["ulw-execute", "work", "dag", "screen-stop", "init", "compact", "mcp"]) expect(known).toContain(name);
  const mentioned = texts.flatMap((file) => named(file).commands);
  expect(mentioned).toContain("visual-qa");
  expect(mentioned).toContain("init-deep-advisor");
  expect(texts.flatMap((file) => named(file).skills)).toContain("onboarding");
});
