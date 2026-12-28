import { readFileSync, writeFileSync, symlinkSync } from "node:fs";
import { delimiter, join } from "node:path";
import { check, equal, repoRoot } from "../lib.mjs";

export function project(world) {
  world.settings({ trustedWorkspaces: [world.work] });
  symlinkSync(
    join(repoRoot, "node_modules"),
    join(world.work, "node_modules"),
    "dir",
  );
  world.extraEnv.PATH = `${join(repoRoot, "node_modules", ".bin")}${delimiter}${process.env.PATH ?? ""}`;
  const source =
    "export function greet(value: string) { return value; }\nexport function second() { return greet('one'); }\nconst broken: number = 'wrong';\n";
  const other = "import { greet } from './main';\ngreet('two');\n";
  writeFileSync(join(world.work, "main.ts"), source);
  writeFileSync(join(world.work, "other.ts"), other);
  writeFileSync(
    join(world.work, "tsconfig.json"),
    JSON.stringify({
      compilerOptions: { strict: true, target: "ES2022", module: "commonjs" },
      include: ["*.ts"],
    }),
  );
  return { source, other };
}

export default async function realServer(world) {
  const before = project(world);
  const calls = [
    ["code_diagnostics", { path: "." }],
    ["code_definition", { path: "other.ts", line: 2, column: 2 }],
    ["code_references", { path: "main.ts", line: 1, column: 18 }],
    ["code_symbols", { path: "main.ts" }],
    ["code_symbols", { query: "greet" }],
    [
      "code_rename",
      { path: "main.ts", line: 1, column: 18, newName: "welcome" },
    ],
  ];
  world.script(
    calls.map(([name, args], index) => ({
      ...(index === 0
        ? { match: "inspect" }
        : { onTool: `^${calls[index - 1][0]}$` }),
      times: 1,
      toolCalls: [{ name, arguments: args }],
    })),
  );
  const run = await world.ask("inspect project");
  check(run.code === 0, `engine exit ${run.code}: ${run.stderr.slice(-500)}`);
  const results = world
    .modelLog()
    .filter((record) => record.kind === "request")
    .flatMap((record) => record.toolResults ?? []);
  const get = (name) => results.filter((result) => result.toolName === name);
  check(
    get("code_diagnostics")[0]?.text.includes("main.ts:3:"),
    `missing type diagnostic: ${JSON.stringify(results).slice(0, 1200)}`,
  );
  const locations = (name) =>
    get(name)[0]
      ?.text.split("\n")
      .filter((line) => /\.ts:\d+:\d+$/.test(line)) ?? [];
  equal(locations("code_definition").length, 1, "exactly one definition");
  equal(locations("code_references").length, 3, "exactly three references");
  check(
    get("code_symbols")[0]?.text.includes("greet kind=12") &&
      get("code_symbols")[0]?.text.includes("second kind=12"),
    "both document functions",
  );
  check(
    get("code_symbols")[1]?.text.includes("greet kind=12"),
    "workspace symbol search",
  );
  const rename = get("code_rename")[0]?.text ?? "";
  check(
    rename.split("\n").filter((line) => line.includes("=> welcome")).length >=
      3,
    `rename edits: ${rename}`,
  );
  check(
    rename.includes("main.ts:") && rename.includes("other.ts:"),
    "rename spans two files",
  );
  equal(
    readFileSync(join(world.work, "main.ts"), "utf8"),
    before.source,
    "main file unchanged",
  );
  equal(
    readFileSync(join(world.work, "other.ts"), "utf8"),
    before.other,
    "other file unchanged",
  );
}
