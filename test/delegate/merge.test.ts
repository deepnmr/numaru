import { expect, test } from "bun:test";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  createWorktree,
  git,
  mergeWorktree,
  removeWorktree,
} from "../../src/delegate/worktree.ts";
import { initRepo } from "./support.ts";

for (const mode of ["patch", "branch"] as const)
  test(`${mode} merges task changes and restores clean parent on conflict`, () => {
    const root = mkdtempSync(join(tmpdir(), "numaru-merge-"));
    try {
      initRepo(root);
      const state = mkdtempSync(join(tmpdir(), "numaru-state-"));
      try {
        const worktree = createWorktree(root, state, "success");
        writeFileSync(join(worktree.path, "file.txt"), "child\n");
        if (mode === "branch") {
          git(worktree.path, ["add", "."]);
          git(worktree.path, ["commit", "-qm", "child"]);
        }
        mergeWorktree(root, worktree, mode);
        expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("child\n");
        if (mode === "patch") git(root, ["commit", "-qam", "applied"]);
        const conflict = createWorktree(root, state, "conflict");
        writeFileSync(join(conflict.path, "file.txt"), "conflicting child\n");
        git(conflict.path, ["add", "."]);
        git(conflict.path, ["commit", "-qm", "conflicting child"]);
        writeFileSync(join(root, "file.txt"), "parent\n");
        git(root, ["commit", "-qam", "parent"]);
        const before = git(root, ["status", "--porcelain"]);
        expect(() => mergeWorktree(root, conflict, mode)).toThrow(
          /conflict|CONFLICT/,
        );
        expect(git(root, ["status", "--porcelain"])).toBe(before);
        expect(readFileSync(join(root, "file.txt"), "utf8")).toBe("parent\n");
        removeWorktree(root, conflict);
      } finally {
        rmSync(state, { recursive: true, force: true });
      }
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
