import { expect, test } from "bun:test";
import { changesFiles } from "../../src/delegate/blocking.ts";

test("while a reader runs, the screen may be looked at but not acted on, as with the browser", () => {
  for (const action of ["status", "list", "tree", "locate", "menus", "capture", "wait"]) expect(changesFiles("screen", { action, args: {} })).toBe(false);
  for (const action of ["type", "click", "press", "chord", "set", "menu", "drag", "open"]) expect(changesFiles("screen", { action, args: {} })).toBe(true);
  expect(changesFiles("browser", { op: "type" })).toBe(true);
});
