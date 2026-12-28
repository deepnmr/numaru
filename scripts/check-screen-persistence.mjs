// Y77 checks a grant across actual process restarts. No desktop or OS permission is used.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { Permissions } from "../src/screen/policy.ts";

const [stage, root] = process.argv.slice(2);
if (stage) {
  const permissions = new Permissions(root);
  const ui = {
    hasUI: stage === "grant",
    select: async (_title, options) => options[1],
  };
  try {
    await permissions.allow({ key: "mac:apple:example", name: "Example" }, "tree", ui, new AbortController().signal);
    console.log(`${stage}: allowed`);
  } catch (error) {
    console.error(`${stage}: ${error.message}`);
    process.exitCode = 1;
  }
} else {
  const folder = mkdtempSync(join(tmpdir(), "numaru-consent-"));
  try {
    for (const step of ["grant", "restart"]) {
      const child = spawnSync(process.execPath, [fileURLToPath(import.meta.url), step, folder], { stdio: "inherit", timeout: 10000 });
      if (child.error) throw child.error;
      if (child.status !== 0) {
        process.exitCode = 1;
        break;
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
}
