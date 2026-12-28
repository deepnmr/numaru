import { lstatSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { check } from "../lib.mjs";
import { fakeOcx, install } from "../admin-world.mjs";
export default async function scenario(world) {
  await install(world);
  fakeOcx(world);
  world.script([
    {
      match: "save note",
      toolCalls: [
        {
          name: "memory",
          arguments: {
            op: "save",
            name: "mode-note",
            description: "Mode test",
            body: "Private note",
            scope: "global",
          },
        },
      ],
    },
  ]);
  const run = await world.ask("save note");
  check(
    run.code === 0 &&
      run.events.some(
        (event) =>
          event.type === "tool_execution_end" && event.toolName === "memory",
      ),
    run.stderr + run.stdout.slice(-1200),
  );
  const root = join(world.home, ".numaru");
  const exceptions = [];
  function walk(path) {
    const name = relative(root, path);
    if (name === "engine" || name.startsWith("engine/")) return;
    const info = lstatSync(path);
    const executable = name === "bin/nmr" || name === "libexec/nmr";
    // git chooses the modes in its own folder; what counts there is that nobody else gets in.
    if (name.includes("/.git/")) {
      if ((info.mode & 0o077) !== 0) exceptions.push(`${name}: ${(info.mode & 0o777).toString(8)} is open to others`);
      if (info.isDirectory()) for (const file of readdirSync(path)) walk(join(path, file));
      return;
    }
    const wanted = info.isDirectory() || executable ? 0o700 : 0o600;
    if ((info.mode & 0o777) !== wanted)
      exceptions.push(
        `${name || "."}: ${(info.mode & 0o777).toString(8)} expected ${wanted.toString(8)}`,
      );
    if (info.isDirectory())
      for (const file of readdirSync(path)) walk(join(path, file));
  }
  walk(root);
  check(exceptions.length === 0, exceptions.join("\n"));
}
