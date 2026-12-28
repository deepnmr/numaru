import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../lib.mjs";

export default async function readBeforeEdit(world) {
  const path = "existing.txt";
  const file = join(world.work, path);
  writeFileSync(file, "before");
  const edit = {
    name: "edit",
    arguments: { path, oldText: "before", newText: "after" },
  };
  const results = () => world.modelLog().flatMap((r) => r.toolResults ?? []);
  world.script([
    {
      toolCalls: [
        edit,
        { name: "write", arguments: { path, content: "overwrite" } },
      ],
    },
  ]);
  const blocked = await world.ask("change without reading");
  equal(blocked.code, 0, "first exit");
  equal(results().length, 2, "both attempts made");
  for (const result of results())
    check(
      result.isError && /read.*first/i.test(result.text),
      "read first required: " + result.text,
    );
  equal(readFileSync(file, "utf8"), "before", "untouched");
  const id = blocked.events.find((e) => e.type === "session")?.id;
  check(id, "session id");
  const args = ["--session", id];
  world.script([{ toolCalls: [{ name: "read", arguments: { path } }] }]);
  const read = await world.ask("read file", { args });
  equal(read.code, 0, "read exit");
  equal(results().at(-1).text.trim(), "before", "read succeeded");
  world.script([
    {
      toolCalls: [
        edit,
        { name: "write", arguments: { path: "new.txt", content: "created" } },
      ],
    },
  ]);
  const retry = await world.ask("edit and write", { args });
  equal(retry.code, 0, "retry exit");
  const last = results().slice(-2);
  for (const result of last) check(!result.isError, "allowed: " + result.text);
  equal(readFileSync(file, "utf8"), "after", "edit worked after resume");
  equal(
    readFileSync(join(world.work, "new.txt"), "utf8"),
    "created",
    "new file allowed",
  );
}
