// A real model's turn followed live with `nmr thread follow`: its text comes in pieces while it writes, its tool with the
// argument, and the end of the turn; what the reader put together is what the session said.
import { spawn } from "node:child_process";
import { check, equal } from "../../e2e/lib.mjs";
import { until } from "../../e2e/scenarios/thread-talks.mjs";
import { liveWorld, mainModel } from "../lib.mjs";

function session(world, args) {
  const [provider, ...rest] = mainModel.split("/");
  const child = spawn(world.nmrPath, ["--mode", "rpc", "--provider", provider, "--model", rest.join("/"), ...args], { cwd: world.work, env: world.env(), stdio: ["pipe", "pipe", "pipe"] });
  const events = [];
  let raw = "";
  child.stdout.on("data", (chunk) => {
    raw += chunk;
    const lines = raw.split("\n");
    raw = lines.pop();
    for (const line of lines)
      try {
        events.push(JSON.parse(line));
      } catch {
        // Not a record of the protocol.
      }
  });
  let counter = 0;
  return {
    events,
    prompt: (message) => child.stdin.write(`${JSON.stringify({ id: `r-${++counter}`, type: "prompt", message })}\n`),
    settled: (from) => until("the turn settles", () => events.slice(from).some((event) => event.type === "agent_settled")),
    close: () => new Promise((done) => (child.once("close", done), child.stdin.end())),
  };
}

export default async function realThreadFollow(world) {
  await liveWorld(world);
  world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false } } });
  const live = session(world, ["--name", "live"]);
  try {
    live.prompt("Answer with the single word OK.");
    await live.settled(0);
    const reader = spawn(world.nmrPath, ["thread", "follow", "live", "--json"], { cwd: world.work, env: world.env(), stdio: ["ignore", "pipe", "pipe"] });
    const lines = [];
    let raw = "";
    reader.stdout.on("data", (chunk) => {
      raw += chunk;
      const parts = raw.split("\n");
      raw = parts.pop();
      for (const part of parts) lines.push({ at: Date.now(), ...JSON.parse(part) });
    });
    const exited = new Promise((done) => reader.once("close", done));
    await until("the reader is there", () => lines.length > 0);
    const from = live.events.length;
    live.prompt("Run the shell command `echo LIVE-FOLLOW` with bash. Then write the eight planets of the solar system as a numbered list, one per line, each with one sentence about it.");
    equal(await exited, 0, "the reader ends with the turn");
    await live.settled(from);
    for (const record of live.events.filter((entry) => entry.type === "message_end" && entry.message?.role === "assistant")) {
      const { stopReason, errorMessage, content } = record.message;
      console.log("assistant", stopReason, String(errorMessage ?? "").match(/\b[45]\d\d\b|rate_limit_exceeded|invalid_request_error/g), content.map((part) => part.name ?? part.type));
    }
    const events = lines.filter((line) => line.event !== undefined);
    const kinds = events.map(({ event }) => event);
    const texts = events.filter(({ event }) => event === "text");
    const tool = events.find(({ event, name }) => event === "tool_start" && name === "bash");
    check(tool?.args.includes("echo LIVE-FOLLOW"), `the tool and its argument: ${JSON.stringify(tool)}`);
    check(kinds.includes("tool_end") && kinds.at(-1) === "turn_end", `in order: ${kinds.join(",")}`);
    equal(lines.at(-1).end, "turn_ended", "the result");
    const said = live.events
      .slice(from)
      .filter((event) => event.type === "message_end" && event.message?.role === "assistant")
      .flatMap((event) => event.message.content.filter((part) => part.type === "text").map((part) => part.text))
      .filter((text) => text !== "");
    const followed = texts.map(({ delta }) => delta).join("");
    check(said.length > 0 && said.every((text) => followed.includes(text.trim())), `the reader has what the session said:\n${followed.slice(0, 600)}\n---\n${said.join("\n").slice(0, 600)}`);
    check(texts.length >= 5, `the text came in pieces: ${texts.length}`);
    const spread = texts.at(-1).at - texts[0].at;
    console.log(`text events: ${texts.length}, over ${spread} ms; events: ${kinds.length}; tools: ${kinds.filter((kind) => kind === "tool_start").length}`);
  } finally {
    await live.close();
  }
}
