import { readFileSync } from "node:fs";
import { join } from "node:path";
import { check, exec, repoRoot } from "../lib.mjs";
import { fakeOcx, install } from "../admin-world.mjs";
export default async function scenario(world) {
  const tarball = await install(world);
  fakeOcx(world);
  let count = 0;
  for (const name of ["README.md", "docs/INSTALL.md"]) {
    const text = readFileSync(join(repoRoot, name), "utf8");
    for (const block of text.matchAll(/```sh nmr-doc-test\n([\s\S]*?)```/g))
      for (const line of block[1].trim().split("\n").filter(Boolean)) {
        const run = await exec("sh", ["-c", line], {
          cwd: world.work,
          env: world.env({ NMR: world.nmrPath, BUNDLE: tarball }),
        });
        check(run.code === 0, `${name}: ${line}: ${run.stdout}${run.stderr}`);
        count++;
      }
  }
  check(count >= 6, `only ${count} executable docs commands`);
}
