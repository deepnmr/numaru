import { expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fixture, initRepo } from "./support.ts";
import {
  createWorktree,
  git,
  restoreWorktree,
  mergeWorktree,
  removeWorktree,
} from "../../src/delegate/worktree.ts";

for (const mode of ["patch", "branch"] as const) {
  for (const swap of ["tree", "parent"]) {
    test(`${mode} rejects relocated ${swap} after restore even with the same git pointer`, () => {
      const fake = fixture(), state = fixture(), outside = fixture();
      try {
        initRepo(fake.home);
        const tree = createWorktree(fake.home, state.home, "moved");
        restoreWorktree(fake.home, state.home, "moved", tree);
        const path = swap === "tree" ? tree.path : dirname(tree.path);
        const moved = join(outside.home, "moved");
        renameSync(path, moved);
        symlinkSync(moved, path, "dir");
        writeFileSync(join(tree.path, "external.txt"), "outside");
        if (mode === "branch") {
          git(tree.path, ["add", "external.txt"]);
          git(tree.path, ["commit", "-qm", "external"]);
        }
        expect(() => mergeWorktree(fake.home, tree, mode)).toThrow("worktree identity");
        expect(existsSync(join(fake.home, "external.txt"))).toBe(false);
        expect(git(fake.home, ["status", "--porcelain"])).toBe("");
      } finally {
        fake.dispose();
        state.dispose();
        outside.dispose();
      }
    });
  }
}

test("merge rejects a changed worktree git pointer before invoking git", () => {
  const fake = fixture();
  const config = mkdtempSync(join(tmpdir(), "numaru-worktree-test-"));
  try {
    initRepo(fake.home);
    const tree = createWorktree(fake.home, config, "pointer-check");
    const pointer = join(tree.path, ".git");
    const original = readFileSync(pointer, "utf8");
    writeFileSync(pointer, `gitdir: ${fake.home}/.git\n`);
    try {
      expect(() => mergeWorktree(fake.home, tree, "patch")).toThrow(
        "worktree identity",
      );
    } finally {
      writeFileSync(pointer, original);
      removeWorktree(fake.home, tree);
    }
  } finally {
    fake.dispose();
    rmSync(config, { recursive: true, force: true });
  }
});
