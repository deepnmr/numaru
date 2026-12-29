import { expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

test("a task that changed nothing is not called merged", () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-merge-"));
  const state = mkdtempSync(join(tmpdir(), "numaru-state-"));
  try {
    initRepo(root);
    expect(mergeWorktree(root, createWorktree(root, state, "idle"), "patch").text).toStartWith("The task changed nothing that a patch could carry.");
    expect(git(root, ["status", "--porcelain"])).toBe("");
  } finally {
    for (const path of [root, state]) rmSync(path, { recursive: true, force: true });
  }
});

test("a patch merge names the submodule changes it cannot carry and the folder that keeps them", () => {
  const root = mkdtempSync(join(tmpdir(), "numaru-merge-"));
  const state = mkdtempSync(join(tmpdir(), "numaru-state-"));
  const local = ["-c", "protocol.file.allow=always"];
  try {
    const sub = join(root, "sub-origin");
    const main = join(root, "main");
    for (const path of [sub, main]) {
      mkdirSync(path);
      initRepo(path);
    }
    git(main, [...local, "submodule", "add", "-q", sub, "lib"]);
    git(main, ["commit", "-qm", "lib"]);
    const worktree = createWorktree(main, state, "submodule");
    git(worktree.path, [...local, "submodule", "update", "-q", "--init"]);
    writeFileSync(join(worktree.path, "lib", "file.txt"), "inside\n");
    git(join(worktree.path, "lib"), ["-c", "user.email=test@example.invalid", "-c", "user.name=Test", "commit", "-qam", "inside"]);
    writeFileSync(join(worktree.path, "file.txt"), "child\n");
    const result = mergeWorktree(main, worktree, "patch");
    expect(readFileSync(join(main, "file.txt"), "utf8")).toBe("child\n");
    expect(git(main, ["status", "--porcelain"])).toBe(" M file.txt\n");
    expect(result.omittedSubmodules).toEqual(["lib"]);
    expect(result.retainedDir).toBe(worktree.path);
    expect(result.text).toContain("lib");
    expect(result.text).toContain(worktree.path);
    expect(readFileSync(join(worktree.path, "lib", "file.txt"), "utf8")).toBe("inside\n");
  } finally {
    rmSync(state, { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  }
});
