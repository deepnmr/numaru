import { fileURLToPath } from "node:url";
import { createFake } from "../support/fake-api.ts";
import { waiting } from "../../src/core/waiting.ts";
import { delegate } from "../../src/delegate/index.ts";
import type { FeatureModule } from "../../src/contract.ts";
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { git } from "../../src/delegate/worktree.ts";

export function initRepo(path: string) {
  git(path, ["init", "-q"]);
  git(path, ["config", "user.email", "test@example.invalid"]);
  git(path, ["config", "user.name", "Test"]);
  writeFileSync(join(path, "file.txt"), "base\n");
  git(path, ["add", "."]);
  git(path, ["commit", "-qm", "initial"]);
}

export function fixture(...extra: FeatureModule[]) {
  return createFake(
    waiting,
    {
      name: "location",
      setup(api) {
        api.layer.dir = fileURLToPath(new URL("../../", import.meta.url));
      },
    },
    ...extra,
    delegate,
  );
}

export function gate<T>() {
  return Promise.withResolvers<T>();
}
