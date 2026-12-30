import { expect, test } from "bun:test";
import { redactSecrets } from "../../src/core/secrets.ts";
import type { Info, Stream } from "../../src/thread/endpoint.ts";
import { createFake } from "../support/fake-api.ts";
import { createWatchers, streamMasker } from "../../src/thread/watch.ts";

function stream(parts: string[]) {
  const masker = streamMasker();
  return parts.map((part) => masker.push(part)).join("") + masker.flush();
}

const value = "a".repeat(40);
const begin = "-----BEGIN RSA PRIVATE " + "KEY-----";
const end = "-----END RSA PRIVATE " + "KEY-----";
const samples = [
  `AKIA${"A".repeat(16)}`, `ghp_${value}`, `github_pat_${value}`, `sk-proj-${value}`,
  `xoxb-${value}`, `AIza${value.slice(5)}`, `glpat-${value}`, `npm_${value}`, `rk_live_${value}`,
  `xai-${value}`, `xapp-${value}`, `AWS_SECRET_ACCESS_KEY \t= \t"${value}"`,
  `aws_secret_access_key:\t'${value}'`, `aws_secret_access_key \t=${value}`,
  `(bEaReR\n\t${value}==)`, `:Basic\t${value}=`, `eyJ${value}.eyJ${value}.${value}`,
  `https://유저:비밀${value}@host/`, `${begin}\nbody\n${end}`,
  "-----BEGIN PGP PRIVATE " + "KEY BLOCK-----\nbody without footer",
];

test("every built-in secret shape matches whole-text redaction at every split", () => {
  for (const sample of samples) {
    const text = `before ${sample} after `;
    const expected = redactSecrets(text);
    expect(expected.masked).toBe(1);
    expect(stream([...text])).toBe(expected.text);
    for (let i = 0; i <= text.length; i++) expect(stream([text.slice(0, i), text.slice(i)])).toBe(expected.text);
  }
});

test("oversized pending credentials hide both sides of the limit and resume after a delimiter", () => {
  const long = "x".repeat(20_000);
  for (const start of ["Bearer ", "Basic ", "sk-", "https://user:", `eyJ${value}.eyJ`]) {
    const result = stream([`before ${start}${long}`, "hidden", "tail", " after "]);
    expect(result).toMatch(/^before \[masked:[^\]]+\] after $/);
    expect(stream([start + long, "hidden"])).not.toContain("hidden");
  }
  const spaces = "\t".repeat(20_000);
  expect(stream(["AWS_SECRET_ACCESS_KEY", spaces, "=", spaces, value])).toBe("[masked:aws-secret-key]");
  expect(stream([begin, "\nbody ".repeat(5000), "hidden", ...end, " after "])).toBe("[masked:private-key] after ");
});

test("ordinary text streams promptly even when a large delta ends in a partial secret", () => {
  const masker = streamMasker();
  const words = "ordinary words ".repeat(2000);
  expect(masker.push(words + "sk-")).toBe(words);
  expect(masker.push(value + " 끝")).toBe("[masked:provider-key] 끝");
  expect(masker.push(" more text ")).toBe(" more text ");
  expect(masker.flush()).toBe("");
});

const state: Info = {
  thread_id: "session", name: null, cwd: "/", file: null, surface: "program", phase: "mid_turn",
  turn_id: "1", model: null, thinking: "off", user_is_writing: false, waiting: [],
};

async function textOf(reader: Stream) {
  let text = "";
  for await (const event of reader.events) {
    if (typeof event === "object" && event && "delta" in event && typeof event.delta === "string") text += event.delta;
  }
  return text;
}

function session() {
  const fake = createFake();
  const watch = createWatchers(fake.api);
  watch.turnStarted(state.turn_id);
  // message_update isn't in the typed hook contract yet.
  const delta = (delta: string) => fake.fire("message_update" as never, { assistantMessageEvent: { type: "text_delta", contentIndex: 0, delta } } as never);
  return { watch, delta, [Symbol.dispose]: () => fake.dispose() };
}

test("a late reader gets masked continuations even when nobody saw the prefix", async () => {
  using s = session();
  await s.delta("earlier Bearer ");
  const reader = s.watch.open(state);
  await s.delta(`${value} after`);
  s.watch.close("quit");
  expect(await textOf(reader)).toBe("[masked:bearer-token] after");
});

test("a reconnect inside a private key skips the body and resumes after its footer", async () => {
  using s = session();
  const first = s.watch.open(state);
  await s.delta("before -----BEGIN RSA ");
  first.stop();
  await s.delta("PRIVATE KEY-----\ngap\n");
  const reader = s.watch.open(state);
  await s.delta(`body\n${end} after`);
  s.watch.close("quit");
  expect(await textOf(reader)).toBe(" after");
});

test("pending ordinary text is delivered only to readers present when it was written", async () => {
  using s = session();
  const first = s.watch.open(state);
  await s.delta("already pending");
  const second = s.watch.open(state);
  await s.delta("-now visible");
  const third = s.watch.open(state);
  s.watch.close("quit");
  expect(await textOf(first)).toBe("already pending-now visible");
  expect(await textOf(second)).toBe("-now visible");
  expect(await textOf(third)).toBe("");
});
