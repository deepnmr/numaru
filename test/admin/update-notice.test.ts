import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { admin } from "../../src/admin/index.ts";
import { createFake } from "../support/fake-api.ts";
import { newer } from "../../src/admin/update-notice.ts";
import { newer as forward } from "../../scripts/install/install.mjs";

test("proper semver precedence including prerelease and reserved old version", () => {
  for (const version of ["0.0.1", "0.1.0", "0.1.0-alpha", "0.0.9"])
    expect(newer(version, "0.1.0")).toBe(false);
  expect(newer("0.1.1", "0.1.0")).toBe(true);
  expect(newer("1.0.0-beta.10", "1.0.0-beta.2")).toBe(true);
  expect(newer("1.0.0", "1.0.0-rc.1")).toBe(true);
  expect(newer("1.0.0+build", "1.0.0")).toBe(false);
});

test("higher version notifies once daily; equal/lower never notify or install", async () => {
  for (const version of ["9.9.9", "0.1.0", "0.0.1"]) {
    let requests = 0;
    const server = createServer((_req, res) => {
      requests++;
      res.end(JSON.stringify({ version }));
    });
    await new Promise<void>((resolve) =>
      server.listen(0, "127.0.0.1", resolve),
    );
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("address");
    const fake = createFake(admin);
    fake.hasUI = true;
    fake.setSettings("admin", { registry: `http://127.0.0.1:${address.port}` });
    const done = Promise.withResolvers<void>();
    const emit = fake.api.emit;
    fake.api.emit = (name, data) => {
      emit(name, data);
      if (name === "update_checked") done.resolve();
    };
    try {
      await fake.fire("session_start", { reason: "startup" });
      await done.promise;
      expect(fake.notes).toHaveLength(version === "9.9.9" ? 1 : 0);
      if (version === "9.9.9") {
        const message = fake.notes[0]?.message ?? "";
        const npx = message.indexOf("npx numaru@latest");
        const bundle = message.indexOf("nmr upgrade --from <bundle.tgz>");
        expect(npx).toBeGreaterThan(-1);
        expect(bundle).toBeGreaterThan(npx);
      }
      await fake.fire("session_start", { reason: "reload" });
      expect(requests).toBe(1);
      expect(fake.children).toHaveLength(0);
      expect(fake.jobs).toHaveLength(0);
    } finally {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
      fake.dispose();
    }
  }
});

test("dated versions follow the old numbers and count within a day", () => {
  const order = ["0.1.7", "2026.12.28-1", "2026.12.28-2", "2026.12.28-10", "2026.12.29-1", "2027.1.5-1"];
  for (const [i, version] of order.entries())
    for (const [j, other] of order.entries()) expect(newer(version, other)).toBe(i > j);
});

test("an upgrade orders releases as the notice does", () => {
  const order = ["0.1.0-alpha", "0.1.0", "0.1.7", "1.0.0-2", "1.0.0-alpha", "1.0.0-alpha.1", "1.0.0-beta.2", "1.0.0-beta.10", "1.0.0-rc.1", "1.0.0", "2026.12.28-2", "2026.12.28-10", "2026.12.29-1", "2027.1.5-1"];
  for (const version of order) for (const other of order) expect(forward(version, other)).toBe(newer(version, other));
});
