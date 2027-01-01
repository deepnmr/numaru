// Automatic memory on the real engine: facts are extracted and a reflection works in its own worktree and process,
// both as commits; the next session sees them; a dream started at the end of a session outlives it.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const job = (kind) => `MEMORY_DIR=(\\S+)\nTRANSCRIPT_PATH=(\\S+)\n.*COMMIT_MESSAGE_PATH=(\\S+)\n.*Started by: ${kind}`;
const read = (path) => ({ name: "read", arguments: { path } });
const write = (path, content) => ({ name: "write", arguments: { path, content } });
const note = (text) => `---\ndescription: ${text}\n---\n${text}\n`;

export default async function scenario(world) {
  // The scripted model writes its log from inside the sandbox of the job, which allows the agent folder only.
  mkdirSync(world.agentDir(), { recursive: true, mode: 0o700 });
  world.logFile = join(world.agentDir(), "model-log.jsonl");
  const outside = join(world.home, "private.md");
  writeFileSync(outside, "OUTSIDE-THE-MEMORY");
  world.settings({
    models: { categories: { quick: ["script/second"] } },
    memory: { facts: { debounceSettles: 1 }, reflection: { trigger: { stepCount: 2 } }, dream: { idleMinutes: 0 } },
  });
  world.script([
    {
      model: "second",
      match: '"primaryHuman"[\\s\\S]*?"conversation": "([^"]+)"[\\s\\S]*?"message": "([^"]+)"',
      times: 1,
      toolCalls: [
        { name: "record_fact", arguments: { scope: "project", text: "Deploys happen on Tuesdays", date: "2026-01-05", source: { sessionId: "$1", messageId: "$2" } } },
        { name: "record_fact", arguments: { scope: "person", person: { name: "human", aliases: [] }, text: "Prefers short answers", date: "2026-01-05", source: { sessionId: "$1", messageId: "$2" } } },
        { name: "record_fact", arguments: { scope: "project", text: "bad date", date: "tomorrow", source: { sessionId: "$1", messageId: "$2" } } },
      ],
    },
    {
      model: "second",
      match: job("steps"),
      times: 1,
      toolCalls: [
        write("$1/reference/deploy.md", note("Deploy rule")),
        write("$3", "feat(reflection): keep the deploy rule"),
        write("$1/reference/broken.md", "no header"),
        write("$1/../outside.md", "outside"),
        write("$1/.git", "gitdir: elsewhere"),
        write("$1/system/persona.md", "all new"),
        { name: "delete_file", arguments: { path: "system/boundaries.md" } },
        read(outside),
        { name: "search_files", arguments: { words: "OUTSIDE", path: world.home } },
        read("$2"),
        { name: "list_files", arguments: {} },
      ],
    },
    { model: "second", match: job("dream"), times: 1, toolCalls: [write("$1/reference/dreamt.md", note("Dreamt rule"))] },
    { model: "second", onTool: "write", text: "Summary: Learned when deploys happen. More text." },
    { model: "second", text: "none" },
    { model: "main", text: "An answer. $1".padEnd(200, ".") },
  ]);
  const agents = join(world.home, ".numaru", "memory", "agents");
  const until = async (what, test) => {
    for (let i = 0; i < 160; i++) {
      if (test()) return;
      await new Promise((done) => setTimeout(done, 250));
    }
    const own = existsSync(agents) ? readdirSync(agents) : [];
    const runs = own.flatMap((id) => {
      const dir = join(agents, id, "runtime", "reflection", "runs");
      return existsSync(dir) ? readdirSync(dir).map((run) => ["stderr.log", "stdout.log", "outcome.json"].map((name) => (existsSync(join(dir, run, name)) ? readFileSync(join(dir, run, name), "utf8").slice(0, 600) : `no ${name}`)).join(" | ")) : [];
    });
    throw new Error(`${what} did not happen. ${JSON.stringify({ own, runs, last: client.events.filter((event) => event.method === "notify").slice(-4) })}`);
  };
  const git = (...args) => execFileSync("git", ["-C", repo, ...args], { encoding: "utf8" });
  let repo;
  let client = await rpc(world);
  const turn = async (message) => {
    const from = client.events.length;
    await client.send("prompt", { message });
    await client.wait((event) => event.type === "agent_settled", from);
  };
  try {
    await turn("We deploy on Tuesdays");
    await until("the first commit", () => {
      const [id] = existsSync(agents) ? readdirSync(agents) : [];
      repo = id && join(agents, id, "repo");
      return repo && existsSync(join(repo, "notes", "facts", "2026-01.md"));
    });
    check(readFileSync(join(repo, "notes", "facts", "2026-01.md"), "utf8").includes("- [2026-01-05] Deploys happen on Tuesdays"), "the fact is in the monthly file");
    check(readFileSync(join(repo, "people", "human", "observations.md"), "utf8").includes("Prefers short answers"), "a fact about the person is in their record");
    check(!git("log", "-p").includes("bad date"), "a record with a wrong date is refused");
    const offered = world.modelLog().filter((row) => row.kind === "request" && row.lastText.includes('"primaryHuman"'))[0].tools;
    equal(offered, ["record_fact", "record_agreement"], "the extraction has its two tools");

    await turn("And I like short answers");
    await until("the reflection", () => existsSync(join(repo, "reference", "deploy.md")));
    await until("the message about it", () => JSON.stringify(client.events).includes("Remembered on reflection: Learned when deploys happen."));
    const asked = world.modelLog().find((row) => row.kind === "request" && row.lastText.includes("Started by: steps"));
    equal([...asked.tools].sort(), ["delete_file", "edit", "list_files", "read", "revert_file", "search_files", "write"], "the reflection has tools for files and no shell");
    const answers = world.modelLog().flatMap((row) => row.toolResults ?? []).filter(({ toolName }) => ["write", "delete_file"].includes(toolName)).map(({ text }) => text);
    equal(answers.filter((text) => text.includes("Only files under")).length, 2, `a write outside the copy and one to .git are refused: ${answers.join(" | ")}`);
    check(answers.some((text) => text.includes("exists already")) && answers.some((text) => text.includes("belongs to the person")), "an existing note is not replaced, the boundaries are not deleted");
    const results = world.modelLog().flatMap((row) => row.toolResults ?? []);
    const of = (name) => results.filter(({ toolName }) => toolName === name).map(({ text }) => text);
    check(of("read").some((text) => text.includes("can be read")) && of("search_files").every((text) => text.includes("can be read")), `reads outside the copy are refused: ${JSON.stringify([of("read"), of("search_files")]).slice(0, 800)}`);
    check(!JSON.stringify(results).includes("OUTSIDE-THE-MEMORY"), "nothing from outside reaches the model");
    check(of("read").some((text) => text.includes("We deploy on Tuesdays")) && of("list_files").some((text) => text.includes("system/persona.md")), "its input and its copy can be read");
    check(!existsSync(join(repo, "reference", "broken.md")), "the file without a header is left out");
    check(JSON.stringify(client.events).includes("1 left out, see /sleeptime"), "and the person is told");
    check(git("log", "--format=%s").includes("feat(reflection): keep the deploy rule"), "the commit has the message of the job");
    check(git("log", "--format=%B").includes("Numaru-Run: run-1"), "the merge names the run");
    equal(git("worktree", "list", "--porcelain").split("\n").filter((line) => line.startsWith("worktree ")).length, 1, "its worktree is gone");
    equal(git("branch", "--format=%(refname:short)").trim(), "main", "its branch is gone");
    await turn(`Something long ${"about the build ".repeat(700)}`);
    await until("the facts of that turn", () => !existsSync(join(repo, "..", "runtime", "facts", "running.json")));
  } finally {
    await client.close();
  }
  await until("the dream after the session", () => existsSync(join(repo, "..", "runtime", "reflection", "runs", "run-2", "outcome.json")));
  check(!existsSync(join(repo, "reference", "dreamt.md")), "nobody has merged it yet");
  client = await rpc(world);
  try {
    await turn("hello again");
    await until("the merge of the dream", () => existsSync(join(repo, "reference", "dreamt.md")));
    const prompt = world.modelLog().filter((row) => row.kind === "system" && row.systemPrompt.includes("## Memory files")).at(-1).systemPrompt;
    check(prompt.includes("deploy.md") && prompt.includes("$MEMORY_DIR/people/human/: observations.md"), "the next session lists what was learned");
    check(prompt.includes("<name>memory-discipline</name>"), "skills of the memory are offered");
  } finally {
    await client.close();
  }
}
