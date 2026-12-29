import { expect, test } from "bun:test";
import { adminPart } from "../../src/admin/cli.ts";
import { reinstallStep, reinstallVariable, unloadable } from "../../src/core/reinstall.ts";

test("a missing part is named with the command that installs numaru again, the launcher's own when it gave one", async () => {
  const before = process.env[reinstallVariable];
  try {
    delete process.env[reinstallVariable];
    expect(reinstallStep()).toBe("reinstall numaru with: npx numaru@latest");
    expect(reinstallStep({ [reinstallVariable]: "  brew reinstall numaru " })).toBe("reinstall numaru with: brew reinstall numaru");
    expect(reinstallStep({ [reinstallVariable]: " " })).toBe("reinstall numaru with: npx numaru@latest");
    const missing = Object.assign(new Error("Cannot find module '/opt/numaru/src/screen/cli.ts'\nRequire stack: x"), { code: "ERR_MODULE_NOT_FOUND" });
    let attempts = 0;
    const load = async () => {
      attempts++;
      throw missing;
    };
    for (let i = 0; i < 2; i++)
      await expect(adminPart("screen", load)).rejects.toThrow(
        "nmr screen is unavailable: it could not be loaded (Cannot find module '/opt/numaru/src/screen/cli.ts'). Part of this numaru installation is missing; reinstall numaru with: npx numaru@latest, then run the command again.",
      );
    expect(attempts).toBe(2);
    const broken = new SyntaxError("Unexpected token");
    await expect(adminPart("thread", async () => Promise.reject(broken))).rejects.toBe(broken);
    expect(await adminPart("thread", async () => ({ main: 1 }))).toEqual({ main: 1 });
    process.env[reinstallVariable] = "curl -fsSL https://example.invalid/install.sh | sh";
    expect(unloadable("The browser", new Error("gone"))).toBe(
      "The browser is unavailable: it could not be loaded (gone). Part of this numaru installation is missing; reinstall numaru with: curl -fsSL https://example.invalid/install.sh | sh, then start a new session.",
    );
  } finally {
    if (before === undefined) delete process.env[reinstallVariable];
    else process.env[reinstallVariable] = before;
  }
});
