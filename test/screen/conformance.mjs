// Invoke a locally built helper, never via a shell. No input or screenshot request.
import { strict as assert } from "node:assert";
import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { encode } from "../../src/screen/wire.ts";
import { transport } from "../../src/screen/transport.ts";
const [platform, file, ...args] = process.argv.slice(2);
assert.ok(
  ["darwin", "linux", "win32"].includes(platform) && isAbsolute(file),
  "expected platform and absolute executable",
);
if (platform === "darwin" && args[0] !== "--gui-client") {
  const { GuiSession } = await import("../../scripts/screen/mac/gui.mjs");
  const gui = new GuiSession();
  try {
    const client = gui.lines(process.execPath, [
      new URL(import.meta.url).pathname,
      platform,
      file,
      "--gui-client",
    ]);
    assert.equal(await client.read(), "PASS protocol conformance darwin");
    await client.finish();
  } finally {
    gui.dispose();
  }
  process.exit(0);
}
const signal = new AbortController().signal;
const mac =
  platform === "darwin"
    ? await import("../../src/screen/platform/launchd.ts")
    : null;
const accept = async () => {};
if (mac)
  await (
    await import("../../src/screen/platform/macos.ts")
  ).verify(file, accept);
const launch = { file, args, env: process.env, cwd: process.cwd() };
for (const mode of ["close", "stop"]) {
  const b = mac
    ? await mac.connectMac(process.cwd(), file, accept, () => {})
    : transport(launch, () => {});
  try {
    const hello = await b.request(
      "hello",
      { clientBuild: "1", platform },
      signal,
    );
    assert.equal(hello.data?.platform, platform);
    assert.ok(hello.data.limits.nodes <= 500);
    const probe = await b.request("probe", {}, signal);
    assert.ok(probe.ok, JSON.stringify(probe.error));
    assert.ok(Array.isArray(probe.data.rights));
    if (mode === "stop") {
      const start = performance.now();
      const release = await b.stop("user");
      assert.ok(release.stopped && release.released);
      assert.equal(release.remainingKeys + release.remainingButtons, 0);
      assert.ok(performance.now() - start < 1000);
    }
  } finally {
    await b.close();
  }
}
const greeting = encode(
  "hello",
  { clientBuild: "1", platform },
  "sample",
  1,
  1500,
);
for (const input of [
  greeting.replace('"v":1', '"v":2'),
  greeting.replace("{", '{"v":1,'),
  greeting.replace("{", '{"extra":1,'),
  greeting.replace(platform, "wrong-platform"),
]) {
  let result;
  if (mac) {
    const { socket, close } = await mac.macChannel(process.cwd(), file, accept);
    try {
      const { once } = await import("node:events");
      const data = once(socket, "data", { signal: AbortSignal.timeout(5000) });
      socket.write(input);
      result = JSON.parse((await data)[0].toString());
    } finally {
      await close();
    }
  } else
    result = JSON.parse(
      execFileSync(file, args, { input, encoding: "utf8", timeout: 5000 }),
    );
  assert.equal(result.ok, false);
  assert.equal(result.error.code, "Protocol");
}
console.log("PASS protocol conformance " + platform);
