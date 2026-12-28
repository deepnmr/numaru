// The data-scientist skill from an installed copy: offered to the model, its kernel speaking the cell protocol, and its probe.
import { existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, exec } from "../lib.mjs";

export default async function scenario(world) {
  world.script([
    { match: "which city sells most", times: 1, toolCalls: [{ name: "bash", arguments: { command: "true" } }] },
    { onTool: ".", text: "done" },
  ]);
  const run = await world.ask("which city sells most");
  equal(run.code, 0, run.stderr);
  const prompt = world.modelLog().filter((entry) => entry.kind === "system").at(-1)?.systemPrompt ?? "";
  const file = /<location>([^<]+\/skills\/data-scientist\/SKILL\.md)<\/location>/.exec(prompt)?.[1];
  check(file, "the model is offered the skill with its location");
  const scripts = join(file, "..", "scripts");
  for (const name of ["kernel.py", "kernel.mjs", "deps.mjs", "probe.mjs", "uv.mjs", "quick-query.py"]) check(existsSync(join(scripts, name)), `${name} is beside the skill`);

  const kernel = await exec("python3", [join(scripts, "kernel.py")], { cwd: world.work, env: world.env(), input: "sales = {'Seoul': 3, 'Busan': 2}\n%%\nmax(sales, key=sales.get)\n%%\n" });
  equal(kernel.code, 0, kernel.stderr);
  check(/%%done 1 ok [\d.]+s\n'Seoul'\n%%done 2 ok/.test(kernel.stdout), `the kernel keeps its names between cells: ${kernel.stdout}`);

  writeFileSync(join(world.work, "sales.csv"), "city,amount\nSeoul,3\nBusan,2\n");
  const probe = await exec("node", [join(scripts, "probe.mjs"), "sales.csv"], { cwd: world.work, env: world.env() });
  equal(probe.code, 0, probe.stderr);
  equal(JSON.parse(probe.stdout).files[0].placement, "memory", "a small file belongs in memory");
}
