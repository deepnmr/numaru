// The github skill of an installed copy: /github brings its procedure, and a wait for checks that runs in the monitor
// wakes the session with the verdict. A small server on this computer stands in for GitHub.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { live } from "./bg-completion-wakes.mjs";

export default async function scenario(world) {
  const sha = "c".repeat(40);
  const tokens = new Set();
  let polls = 0;
  const app = createServer((request, response) => {
    tokens.add(request.headers.authorization);
    request.resume();
    response.setHeader("content-type", "application/json");
    if (request.url !== "/graphql") return response.end(request.url.includes("/rules/") ? "[]" : "{}");
    polls += 1;
    const node = { __typename: "CheckRun", name: "unit", status: "COMPLETED", conclusion: "FAILURE", startedAt: "2026-12-29T00:00:00Z", isRequired: true, detailsUrl: "u", checkSuite: { app: { slug: "actions" }, workflowRun: { databaseId: 77, event: "push", workflow: { name: "ci" } } } };
    response.end(JSON.stringify({ data: { repository: { pullRequest: { headRefOid: sha, baseRefName: "main", commits: { nodes: [{ commit: { statusCheckRollup: { contexts: { pageInfo: { hasNextPage: false }, nodes: [node] } } } }] } } } } }));
  });
  await new Promise((done) => app.listen(0, "127.0.0.1", done));
  Object.assign(world.extraEnv, { NUMARU_GITHUB_API: `http://127.0.0.1:${app.address().port}/`, GH_TOKEN: "scenario-token" });
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  mkdirSync(world.agentDir(), { recursive: true });
  writeFileSync(join(world.agentDir(), "engine.json"), JSON.stringify({ permissions: { default: "allow", rules: [{ tool: "bash", action: "allow", match: "*" }] } }));
  try {
    world.script([{ text: "procedure received" }]);
    const first = await world.ask("/github wait for 42");
    equal(first.code, 0, first.stderr);
    const file = /This procedure is ([^"\\]+\/skills\/github\/SKILL\.md)/.exec(JSON.stringify(world.modelLog()))?.[1];
    check(file, "the command says where the procedure lies");
    const answer = join(world.work, "pr-42.json");
    const command = `node ${JSON.stringify(join(file, "..", "scripts", "github.mjs"))} pr wait 42 --repo o/n --head ${sha} > ${JSON.stringify(answer)} 2>&1; echo CI_SETTLED $?`;
    world.script([
      { match: "watch the checks", times: 1, toolCalls: [{ name: "monitor", arguments: { op: "command", title: "checks of 42", pattern: "^CI_SETTLED", command } }] },
      { onTool: "monitor", text: "Watching." },
      { text: "Woken." },
    ]);
    const session = await live(world);
    try {
      session.send("watch the checks");
      await session.until((events) => events.some((entry) => entry.type === "message_end" && JSON.stringify(entry).includes("Woken.")));
    } finally {
      await session.close();
    }
    check(JSON.stringify(world.modelLog().filter((entry) => entry.kind === "context_with_system")).includes("checks of 42: CI_SETTLED 1"), "the model is told how the wait ended");
    const told = JSON.parse(readFileSync(answer, "utf8"));
    equal([told.verdict, told.failing[0].runId, told.headSha, polls], ["fail", 77, sha, 1], "the answer in the file");
    equal([...tokens], ["Bearer scenario-token"], "the login of the session was used");
  } finally {
    app.closeAllConnections();
    await new Promise((done) => app.close(done));
  }
}
