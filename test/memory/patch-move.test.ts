import { expect, test } from "bun:test";
import { planEdit } from "../../src/memory/edit.ts";
import { stampChanges } from "../../src/memory/provenance.ts";
import { Repo } from "../../src/memory/repo.ts";

const user = "provenance: user reply to 0123456789abcdef (reference only)";
const note = (line: string) => `---\ndescription: Color\n${line}\n---\nblue`;
const move = "*** Update File: a.md\n*** Move to: b.md";

class Fixture extends Repo {
  readonly files = new Map([["a.md", note(user)], ["other.md", note("provenance: agent")]]);
  override read(path: string) { return this.files.get(path); }
}

function patch(steps: string, repo = new Fixture(import.meta.dir, "fixture")) {
  const input = `*** Begin Patch\n${steps}\n*** End Patch`;
  const changes = planEdit(repo, "apply_patch", { input });
  return stampChanges(repo, changes, { source: "inferred" });
}

for (const [steps, destination] of [[move, "b.md"], [move + "\n*** Update File: b.md\n*** Move to: c.md", "c.md"]] as const) {
  test(`editing a move to ${destination} downgrades the original user stamp`, () => {
    const changes = patch(`${steps}\n@@\n-blue\n+green`);
    expect(changes.get("a.md")).toBeNull();
    expect(changes.get(destination)).toBe(note("provenance: mixed").replace("blue", "green"));
  });
}

test("an added note does not inherit a deleted move's stamp", () => {
  const changes = patch(`${move}\n*** Delete File: b.md\n*** Add File: b.md\n+new`);
  expect(changes.get("b.md")).toContain("provenance: inferred");
});

test("a move without edits preserves original formatting and provenance byte for byte", () => {
  const repo = new Fixture(import.meta.dir, "fixture");
  const original = note(user).replaceAll("\n", "\r\n");
  repo.files.set("a.md", original);
  expect(patch(move, repo).get("b.md")).toBe(original);
});

for (const change of [`-${user}`, `-${user}\n+${user} `, `-${user}\n+provenance: agent`, ` ${user}\n+Provenance: agent`]) {
  test(`a move rejects provenance changes before normalization: ${change}`, () => {
    expect(() => patch(`*** Delete File: other.md\n${move}\n@@\n${change}`)).toThrow(/provenance/);
  });
}
