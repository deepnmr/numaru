import { afterEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { waiting } from "../../src/core/waiting.ts";
import { ulw } from "../../src/ulw/index.ts";
import { createFake, text, type Fake } from "../support/fake-api.ts";

let fake: Fake | undefined;
afterEach(() => fake?.dispose());

const brief = { brief: "Ship it", goals: [{ title: "First", objective: "Do it", successCriteria: [{ scenario: "curl /health", expectedEvidence: "200" }] }] };

test("a full disk is named with what to do, and the state stays as it was", async () => {
  fake = createFake(waiting, ulw);
  for (const code of ["ENOSPC", "EDQUOT"]) {
    const full = spyOn(fs, "appendFileSync").mockImplementation(() => {
      throw Object.assign(new Error(`${code}: no space left on device, write`), { code });
    });
    const result = await fake.call("ulw_loop", { op: "create", ...brief });
    full.mockRestore();
    expect(result.isError).toBe(true);
    expect(text(result)).toContain("The disk is full. Free disk space, then make the same call again");
    expect(result.details).toEqual({ code });
    expect(text(await fake.call("ulw_loop", { op: "status" }))).not.toContain("Do it");
  }
});
