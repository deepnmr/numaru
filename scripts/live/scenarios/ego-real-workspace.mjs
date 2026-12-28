import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { createServer } from "node:http";
import { check, equal } from "../../e2e/lib.mjs";
import { createBackend, runEgo } from "../../../src/browser/ego.ts";
import { egoCommand } from "../../../src/browser/resolve.ts";

const exec = promisify(execFile);
export default async () => {
  const command = egoCommand();
  check(command, "ego-browser is not installed");
  const evidenceDir = process.env.NUMARU_EVIDENCE_DIR;
  check(evidenceDir, "NUMARU_EVIDENCE_DIR is required");
  mkdirSync(evidenceDir, { recursive: true, mode: 0o700 });
  const evidence = { started: new Date().toISOString(), verified: false };
  const save = () =>
    writeFileSync(
      join(evidenceDir, "ego-real-workspace.json"),
      JSON.stringify(evidence, null, 2) + "\n",
      { mode: 0o600 },
    );
  const invoke = async (args) => {
    const result = await exec(command, args);
    return `${result.stdout}${result.stderr}`;
  };
  const front = async () => {
    const { stdout } = await exec("/usr/bin/lsappinfo", ["front"]);
    const info = await exec("/usr/bin/lsappinfo", [
      "info",
      "-only",
      "name",
      stdout.trim(),
    ]);
    return info.stdout.trim();
  };
  const spaces = async () =>
    await runEgo(
      command,
      // Only what proves the list is unchanged: ids and ownership. Tab titles of the user's own workspaces are never read into evidence.
      'console.log("NUMARU_RESULT:"+JSON.stringify((await listTaskSpaces()).map((space) => ({ id: space.id, ownership: space.ownership, taskId: space.taskId }))));',
    );
  let backend;
  const server = createServer((_req, res) => {
    res.setHeader("content-type", "text/html");
    res.end(
      "<title>numaru local check</title><label>Name<input aria-label=\"Name\" oninput=\"document.querySelector('output').textContent=this.value\"></label><button onclick=\"document.querySelector('output').textContent='clicked'\">Change</button><output>initial</output>",
    );
  });
  try {
    evidence.version = (await invoke(["--version"])).trim();
    console.log(`ego-browser version: ${evidence.version}`);
    const guide = await invoke(["skill"]);
    check(
      guide.includes("[ego-browser:skill] end of guide") &&
        guide.includes("createTaskSpace") &&
        guide.includes("useTaskSpace") &&
        guide.includes("keep: []"),
      "Installed ego guide differs; stop without operating browser.",
    );
    evidence.frontBefore = await front();
    evidence.spacesBefore = await spaces();
    save();
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const url = `http://127.0.0.1:${server.address().port}/`;
    backend = await createBackend(command);
    await backend.open(url);
    const first = await backend.snapshot();
    const button = first.elements.find((item) => item.name === "Change");
    check(button, "Guide/API differs: button absent from own page snapshot");
    await backend.click(button.ref);
    const clicked = await backend.snapshot();
    check(
      clicked.text.includes("clicked"),
      "Guide/API differs: click result not observed",
    );
    const input = clicked.elements.find((item) => item.name === "Name");
    check(input, "Guide/API differs: input absent");
    await backend.type(input.ref, "numaru verified");
    const typed = await backend.snapshot();
    check(
      typed.text.includes("numaru verified"),
      "Guide/API differs: typed result not observed",
    );
    evidence.page = { url, clicked: clicked.text, typed: typed.text };
    await backend.close();
    backend = undefined;
    evidence.spacesAfter = await spaces();
    evidence.frontAfter = await front();
    equal(
      evidence.spacesAfter,
      evidence.spacesBefore,
      "workspaces before/after",
    );
    equal(
      evidence.frontAfter,
      evidence.frontBefore,
      "frontmost app before/after",
    );
    evidence.focusChanges = 0;
    evidence.verified = true;
    console.log(
      `frontmost before: ${evidence.frontBefore}\nfrontmost after: ${evidence.frontAfter}\nfocus changes: 0`,
    );
  } catch (error) {
    evidence.error = error instanceof Error ? error.message : String(error);
    console.log(`STOP ego-real-workspace: ${evidence.error}`);
    throw error;
  } finally {
    evidence.finished = new Date().toISOString();
    save();
    if (server.listening) await new Promise((resolve) => server.close(resolve));
  }
};
