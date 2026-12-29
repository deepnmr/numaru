// The proof of a junk test inside a real session: the model runs both scripts of the programming skill through bash, and a
// run that the time limit of the bash tool cuts off costs nobody the source.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal, repoRoot } from "../lib.mjs";

const SOURCE = "export const total = (a, b) => a + b;\n";

export default async function scenario(world) {
  const put = (path, text) => {
    mkdirSync(join(world.work, path, ".."), { recursive: true });
    writeFileSync(join(world.work, path), text);
  };
  put("package.json", '{"type":"module"}\n');
  put("total.js", SOURCE);
  const testFile = (assertion) => `import assert from "node:assert";\nimport test from "node:test";\nimport { total } from "./total.js";\ntest("total", () => ${assertion});\n`;
  put("blind.test.js", testFile("assert.equal(total(1, 2), total(1, 2))"));
  put("sees.test.js", testFile("assert.equal(total(1, 2), 3)"));
  put("hangs.test.js", testFile("{ while (total(1, 2) !== 3); }"));
  const scripts = join(repoRoot, "skills", "programming", "scripts");
  const proof = `node '${scripts}/mutation-proof.mjs' --file total.js`;
  const broken = `${proof} --find 'a + b' --replace 'a - b'`;
  const source = () => readFileSync(join(world.work, "total.js"), "utf8");

  const bash = (command, timeout) => [{ name: "bash", arguments: timeout === undefined ? { command } : { command, timeout } }];
  const steps = (first, second) =>
    world.script([{ onTool: "bash", times: 1, toolCalls: second }, { onTool: "bash", text: "finished" }, { toolCalls: first }]);
  steps(bash(`node '${scripts}/check-test-junk.mjs' .`), bash(`${broken} --test 'candidate=node --test blind.test.js' --test 'keeper=node --test sees.test.js'`));
  const found = await world.ask("find junk");
  equal(found.code, 0, `exit: ${found.stderr.slice(-300)}`);
  const outputs = () => world.modelLog().flatMap((row) => row.toolResults ?? []).map((result) => result.text);
  check(outputs()[0].includes("blind.test.js:4: [self-compare]") && outputs()[0].includes("1 finding(s) in 3 test file(s)"), `the blind test is a candidate: ${outputs()[0]}`);
  check(/candidate: green .*keeper: red /s.test(outputs()[1]), `it cannot fail, the other one can: ${outputs()[1]}`);
  equal(source(), SOURCE, "the source is as it was");

  const before = outputs().length;
  steps(bash(`${broken} --test 'x=node hangs.test.js'`, 4), bash(`cat total.js; ${proof} --restore 2>&1`));
  const cut = await world.ask("be impatient");
  equal(cut.code, 0, `exit: ${cut.stderr.slice(-300)}`);
  const [, after] = outputs().slice(before);
  check(after.includes("a - b") && after.includes("had left broken"), `the bash tool ended the run without a chance to tidy up, and the next call says so: ${after}`);
  equal(source(), SOURCE, "after a run that was cut off the source is as it was, too");
}
