// Run on the read-only test CD with the same sources shipped to users.
import { strict as assert } from "node:assert";
import { open } from "../../../src/screen/backend.ts";
const seen = [];
const api = await open(
  "",
  async (file, args) => seen.push({ file, args }),
  () => {},
);
const signal = new AbortController().signal;
try {
  assert.equal(seen.length, 1);
  assert.deepEqual(seen[0].args.slice(0, 4), [
    "-NoLogo",
    "-NoProfile",
    "-NonInteractive",
    "-File",
  ]);
  const hello = await api.request(
    "hello",
    { platform: "win32", clientBuild: "1" },
    signal,
  );
  assert.ok(hello.ok, JSON.stringify(hello));
  const result = await api.request("probe", {}, signal);
  assert.ok(
    result.ok && result.data.local && result.data.lock === "unlocked",
    JSON.stringify(result),
  );
  console.log("PASS registered Windows launcher");
} finally {
  await api.close();
}
