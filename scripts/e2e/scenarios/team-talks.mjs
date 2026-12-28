// A team on the real engine: two members in processes of their own, mail in both directions and between them, each
// message once, a shared list, a restart in between, and nothing left at the end.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";
import { rpc } from "./plan-work-verify.mjs";

const call = (name, args) => ({ name, arguments: args });
const wait = (ms) => new Promise((done) => setTimeout(done, ms));

export default async function scenario(world) {
  const inline_spec = {
    name: "duo",
    members: [
      { name: "ana", category: "quick", prompt: "You are the first. TASK-ANA" },
      { name: "bo", category: "quick", prompt: "You are the second. TASK-BO" },
    ],
  };
  world.settings({ kibitzer: { enabled: false }, models: { categories: { quick: ["script/second"] } } });
  world.script([
    { model: "main", match: "make a team", times: 1, toolCalls: [call("team_create", { inline_spec })] },
    { model: "main", match: "ask ana", times: 1, toolCalls: [call("task_send", { to: "ana", message: "QUESTION-ONE" })] },
    { model: "main", match: "end the team (\\S+)", times: 1, toolCalls: [call("team_delete", { team_run_id: "$1" })] },
    { model: "main", onTool: ".", text: "main done" },
    { model: "main", text: "main heard it" },
    { model: "second", match: "TASK-ANA", times: 1, toolCalls: [call("task_send", { to: "bo", message: "HELLO-FROM-ANA" })] },
    { model: "second", match: "HELLO-FROM-ANA", times: 1, toolCalls: [call("task_send", { to: "lead", message: "BO-HEARD-ANA" })] },
    { model: "second", match: "QUESTION-ONE", times: 1, toolCalls: [call("task_send", { to: "lead", message: "ANSWER-ONE" })] },
    { model: "second", onTool: ".", text: "sent" },
    { model: "second", text: "ready" },
  ]);
  const root = join(world.home, ".numaru", "teams");
  const team = () => (existsSync(root) ? readdirSync(root)[0] : undefined);
  const heard = (client, words) => client.wait((event) => event.type === "message_end" && event.message?.role === "custom" && JSON.stringify(event.message).includes(words));
  const quiet = async (client) => {
    for (let seen = -1; seen !== client.events.length; ) {
      seen = client.events.length;
      await wait(1500);
    }
  };

  let client = await rpc(world);
  try {
    await client.send("prompt", { message: "make a team" });
    await heard(client, "BO-HEARD-ANA");
    await quiet(client);
    const offered = world.modelLog().find((row) => row.kind === "request" && row.model === "second").tools;
    check(offered.includes("task_send") && !offered.includes("team_create") && !offered.includes("task"), `a member writes, it does not lead: ${offered}`);
    equal(readdirSync(join(root, team(), "inbox", "lead", "processed")).length, 1, "the mail of the lead is put away");
    equal(readdirSync(join(root, team(), "inbox", "bo", "processed")).length, 1, "and that of the member");
  } finally {
    await client.close();
  }
  check(team() !== undefined, "the team outlives the process");

  client = await rpc(world, ["--continue"]);
  try {
    await client.send("prompt", { message: "ask ana" });
    await heard(client, "ANSWER-ONE");
    await quiet(client);
    const told = client.events.filter((event) => event.type === "message_end" && event.message?.role === "custom").map((event) => JSON.stringify(event.message));
    check(!told.some((text) => text.includes("BO-HEARD-ANA")), "old mail is not delivered again");
    equal(told.filter((text) => text.includes("ANSWER-ONE") && text.includes("peer_message")).length, 1, "new mail once");
    const sessions = join(world.home, ".numaru", "workers");
    const kept = readdirSync(sessions).map((name) => readFileSync(join(sessions, name, "session", readdirSync(join(sessions, name, "session"))[0]), "utf8"));
    check(kept.some((text) => text.includes("TASK-ANA") && text.includes("QUESTION-ONE")), "ana answered in her old conversation");
    await client.send("prompt", { message: `end the team ${team()}` });
    await quiet(client);
    equal(team(), undefined, "nothing of the team is left");
  } finally {
    await client.close();
  }
}
