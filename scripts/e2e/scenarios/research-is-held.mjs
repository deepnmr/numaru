// The checking program of /ulw-research in an installed copy: the model gets the procedure with its folder and runs the
// program from there. A page and a file are kept, nothing is judged before the brief is settled, a smoothed number is
// refused, and the report goes out once it was read and its numbers come from the ledger.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function scenario(world) {
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { default: "allow", rules: [{ tool: "bash", action: "allow", match: "*" }] } }));
  const app = createServer((_, response) => response.setHeader("content-type", "text/html").end("<h1>Trial</h1><p>Use fell by <b>11.4%</b> (3.1% to 19.7%).</p><script>var x = 20</script>"));
  await new Promise((done) => app.listen(0, "127.0.0.1", done));
  try {
    world.script([{ text: "procedure received" }]);
    const first = await world.ask("/ulw-research what does the filter save");
    equal(first.code, 0, first.stderr);
    const file = /This procedure is ([^"\\]+\/skills\/ulw-research\/SKILL\.md)/.exec(JSON.stringify(world.modelLog()))?.[1];
    check(file, "the command says where the procedure lies");
    writeFileSync(join(world.work, "prices.csv"), "from,eur\n2026-10-01,104.00\n");
    const run = async (args) => {
      world.script([
        { match: "go on", times: 1, toolCalls: [{ name: "bash", arguments: { command: `node ${JSON.stringify(join(file, "..", "scripts", "faithful.mjs"))} ${args}; echo "ENDED $?"` } }] },
        { onTool: "bash", text: "$RESULT" },
      ]);
      const done = await world.ask("go on");
      equal(done.code, 0, done.stderr);
      return done.answer;
    };
    const kept = await run(`keep task prices.csv http://127.0.0.1:${app.address().port}/trial`);
    for (const part of ["S1  prices.csv", "S2  http://127.0.0.1", "ENDED 0"]) check(kept.includes(part), `${part}: ${kept}`);
    writeFileSync(join(world.work, "report.md"), "Use fell by 11.4%, between 5% and 20% [S2]. The filter costs 104.00 euros [S1].\n");
    const unsettled = await run("check task report.md");
    for (const part of ["NOT SETTLED", "brief.md is missing", "ENDED 1"]) check(unsettled.includes(part), `${part}: ${unsettled}`);
    const lines = ["as of: 29 December 2026 (request)", "sources allowed: any (default)", "own calculations: allowed, marked (default)", "read against the sources: yes (default)", "languages: report en; sources en; quotes original (default)", "identifier classes: none (default)", "fallback: quote (default)"];
    writeFileSync(join(world.work, "task", "brief.md"), `## Faithful to\n${lines.map((line) => `- ${line}`).join("\n")}\n`);
    const refused = await run("check task report.md");
    for (const part of ["20 is in no source. S2 has 19.7", "ENDED 1"]) check(refused.includes(part), `${part}: ${refused}`);
    writeFileSync(join(world.work, "report.md"), "Use fell by 11.4%, between 3.1% and 19.7% [S2]. The filter costs 104.00 euros [S1].\n");
    check((await run("check task report.md")).includes("2 of 2 sentences are unread"), "the list for the reader is there");
    check((await run("handover task report.md")).includes("NOT YET"), "unread it does not go out");
    writeFileSync(join(world.work, "answer.txt"), "1 same\n2 same\n");
    check((await run("read task report.md --by helper answer.txt")).includes("OK: 2 sentences read"), "the answers are taken");
    const typed = await run("handover task report.md");
    for (const part of ["NOT YET", "untraceable_number", "come from the ledger"]) check(typed.includes(part), `typed numbers do not go out: ${part}: ${typed}`);
    for (const [source, find, label] of [["S2", "fell by", "saving"], ["S2", "(", "low"], ["S2", "% to", "high"], ["S1", "2026-10-01 |", "price"]])
      check((await run(`fact add task --source ${source} --find ${JSON.stringify(find)} --label ${label}`)).includes("ENDED 0"), `the row ${label} is added`);
    writeFileSync(join(world.work, "report.src.md"), "Use fell by {{F1:saving}}, between {{F2:low}} and {{F3:high}} [S2]. The filter costs {{F4:price}} euros [S1].\n");
    check((await run("fact fill task report.src.md --out report.md")).includes("FILLED: 4"), "the report is filled");
    equal(readFileSync(join(world.work, "report.md"), "utf8"), "Use fell by 11.4%, between 3.1% and 19.7% [S2]. The filter costs 104.00 euros [S1].\n", "as it was written");
    check((await run("handover task report.md")).includes("MAY GO OUT"), "then it does");
    equal(JSON.parse(readFileSync(join(world.work, "task", "handover.json"), "utf8")).read_by, ["helper"], "and the record says who read it");
  } finally {
    app.closeAllConnections();
    await new Promise((done) => app.close(done));
  }
}
