import { expect, test } from "bun:test";
import { createServer } from "node:http";
import { admin } from "../../src/admin/index.ts";
import { createFake } from "../support/fake-api.ts";
import { updateStamp } from "../../src/admin/update-notice.ts";
import { doctor } from "../../src/admin/doctor.ts";

test("request has only package headers and session startup returns before delayed registry", async () => {
  const received = Promise.withResolvers<void>(),
    release = Promise.withResolvers<void>(),
    done = Promise.withResolvers<void>();
  let started = false;
  const server = createServer(async (req, res) => {
    expect(started).toBe(true);
    expect(req.method).toBe("GET");
    expect(req.url).toBe("/numaru/latest");
    expect(Object.keys(req.headers).sort()).toEqual([
      "accept",
      "connection",
      "host",
      "user-agent",
    ]);
    expect(req.headers.accept).toBe("application/json");
    expect(req.headers["user-agent"]).toBe("numaru");
    received.resolve();
    await release.promise;
    res.end('{"version":"9.9.9"}');
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("address");
  const fake = createFake(admin);
  fake.hasUI = true;
  fake.setSettings("admin", { registry: `http://127.0.0.1:${address.port}` });
  fake.api.emit = (name) => {
    if (name === "update_checked") done.resolve();
  };
  try {
    await fake.fire("session_start", { reason: "startup" });
    started = true;
    await received.promise;
    expect(fake.notes).toHaveLength(0);
    release.resolve();
    await done.promise;
    expect(fake.notes).toHaveLength(1);
  } finally {
    release.resolve();
    server.closeAllConnections();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    fake.dispose();
  }
});
test("headless and disabled checks make no request or stamp", async () => {
  for (const enabled of [true, false]) {
    const fake = createFake(admin);
    fake.hasUI = !enabled;
    fake.setSettings("admin", {
      updateCheck: enabled,
      registry: "http://127.0.0.1:1",
    });
    try {
      await fake.fire("session_start", { reason: "startup" });
      expect(updateStamp(fake.shared.configRoot())).toBeUndefined();
      expect(fake.notes).toHaveLength(0);
    } finally {
      fake.dispose();
    }
  }
});
test("unreachable registry is silent and doctor records failure and time", async () => {
  const fake = createFake(admin);
  fake.hasUI = true;
  fake.setSettings("admin", { registry: "http://127.0.0.1:1" });
  const done = Promise.withResolvers<void>();
  fake.api.emit = (name) => {
    if (name === "update_checked") done.resolve();
  };
  try {
    await fake.fire("session_start", { reason: "startup" });
    await done.promise;
    expect(fake.notes).toHaveLength(0);
    const stamp = updateStamp(fake.shared.configRoot());
    expect(stamp?.failure).toContain("ECONNREFUSED");
    expect(stamp?.checkedAt).toBeString();
    const checks = doctor({
      root: fake.shared.configRoot(),
      modules: [admin],
      engine: (args) => (args[0] === "--version" ? "1" : '{"layers":[]}'),
      find: () => undefined,
    });
    expect(checks.find((c) => c.name === "update-check")?.message).toContain(
      "ECONNREFUSED",
    );
  } finally {
    fake.dispose();
  }
});
