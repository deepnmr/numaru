import { expect, test } from "bun:test";
import { join } from "node:path";
import { writePrivateFile } from "../../src/core/private-files.ts";
import { statSync, readFileSync } from "node:fs";
import { createFake } from "../support/fake-api.ts";
import {
  build,
  launcher,
  helperName,
  sourceHash,
} from "../../src/screen/platform/macos.ts";
import { createHash } from "node:crypto";
test("existing helper requires force even when no compiler is present", async () => {
  const f = createFake();
  try {
    const dir = join(f.home, "screen"),
      file = join(dir, helperName);
    writePrivateFile(file, "protected");
    await expect(build(dir, async () => {}, [])).rejects.toThrow("--force");
    expect(readFileSync(file, "utf8")).toBe("protected");
    await expect(build(dir, async () => {}, [], true)).rejects.toThrow(
      "Command Line Tools",
    );
  } finally {
    f.dispose();
  }
});
test("an upgrade never overwrites an installed helper, even when a bundle differs", async () => {
  const f = createFake();
  try {
    const file = join(f.home, "screen", helperName);
    const bundle = join(f.home, "release", helperName);
    for (const [p, content] of [
      [file, "installed"],
      [bundle, "other"],
    ] as const) {
      writePrivateFile(p, content);
      writePrivateFile(p + ".source", sourceHash());
      writePrivateFile(
        p + ".sha256",
        createHash("sha256").update(content).digest("hex"),
      );
    }
    const ino = statSync(file).ino;
    let verified = "";
    await expect(
      launcher(
        f.home,
        async (_, args) => {
          verified = args.at(-1) ?? "";
          throw Error("verify intercepted");
        },
        bundle,
      ),
    ).rejects.toThrow("verify intercepted");
    expect(verified).toBe(file);
    expect(statSync(file).ino).toBe(ino);
    expect(readFileSync(file, "utf8")).toBe("installed");
    writePrivateFile(file + ".source", "different");
    await expect(launcher(f.home, async () => {}, bundle)).rejects.toThrow(
      "source changed",
    );
    expect(statSync(file).ino).toBe(ino);
  } finally {
    f.dispose();
  }
});
