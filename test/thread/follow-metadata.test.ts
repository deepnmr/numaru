import { expect, test } from "bun:test";
import { printer } from "../../src/thread/cli.ts";
import { listen, type Info } from "../../src/thread/endpoint.ts";
import { follow } from "../../src/thread/follow.ts";
import { createWatchers } from "../../src/thread/watch.ts";
import { createFake } from "../support/fake-api.ts";

const key = `sk-${"a".repeat(40)}`;
const mask = "[masked:provider-key]";
const state: Info = {
  thread_id: "session", name: null, cwd: "/", file: null, surface: "program", phase: "idle",
  turn_id: "1", model: null, thinking: "off", user_is_writing: false, waiting: [],
};

test("follow masks display metadata before transmission but preserves routing IDs", () => {
  const fake = createFake();
  try {
    const ids = { thread_id: `thread/${key}`, turn_id: `turn/${key}`, created_by: `parent/${key}` };
    const question = { request_id: `ask/${key}`, kind: "select", title: key, options: [key], placeholder: key };
    const reader = createWatchers(fake.api).open({
      ...state, ...ids, name: key, cwd: `/${key}`, file: `/${key}.json`, model: `local/${key}`, thinking: key, waiting: [question],
    });
    reader.stop();
    expect(reader.first).toMatchObject({
      ...ids, name: mask, cwd: `/${mask}`, file: `/${mask}.json`, model: `local/${mask}`, thinking: mask,
      waiting: [{ ...question, title: mask, options: [mask], placeholder: mask }],
    });
  } finally {
    fake.dispose();
  }
});

for (const json of [false, true]) {
  test(`${json ? "JSON" : "human"} follow output masks fresh names on start and restart`, async () => {
    const fake = createFake();
    const watch = createWatchers(fake.api);
    const serve = (label: string) => listen(fake.home, async () => {
      const reader = watch.open({ ...state, name: `${label} ${key}` });
      watch.close("reload");
      return reader;
    });
    const start = await serve("before");
    const restart = await serve("after");
    try {
      let output = "";
      const display = printer(json, (line) => { output += line; });
      const find = async () => ({ thread_id: state.thread_id, address: start, info: state });
      const holder = async () => restart;
      await follow({ find, holder, gapMs: 0 }, { thread: state.thread_id, until_closed: true, wait_ms: 2000 }, display.show);
      expect(output).not.toContain(key);
      expect(output).toContain(`before ${mask}`);
      expect(output).toContain(`after ${mask}`);
    } finally {
      start.close();
      restart.close();
      fake.dispose();
    }
  });
}
