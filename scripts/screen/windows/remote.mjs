import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";

export function run(platform, scenario) {
  const host = process.env.NUMARU_SCREEN_WINDOWS_HOST;
  const container =
    process.env.NUMARU_SCREEN_WINDOWS_CONTAINER ?? "numaru-screen-1226-win";
  if (
    platform !== "windows" ||
    !/^[a-zA-Z0-9][a-zA-Z0-9@_.-]*$/.test(host ?? "") ||
    !/^numaru-screen-1226-win[a-z0-9-]*$/.test(container) ||
    !/^win-[a-z-]+$/.test(scenario)
  ) {
    console.error(
      "NOT-VERIFIED: set NUMARU_SCREEN_WINDOWS_HOST to the rootless VM host",
    );
    return 2;
  }
  const files = [
    "../../../native/screen-helper/windows/helper.ps1",
    "scenario.ps1",
    "fixture.cs",
    "accessible.cs",
    "client.cs",
  ];
  if (scenario === "win-policy") files.push("policy.ps1");
  if (scenario === "win-uipi") files.push("receiver.cs");
  if (scenario === "win-desktop") files.push("desktop.ps1", "session.ps1");
  if (scenario === "win-conformance")
    files.splice(1, files.length - 1, "conformance.ps1");
  const bundle = Object.fromEntries(
    files.map((name) => [
      name === "conformance.ps1" ? "scenario.ps1" : name.split("/").at(-1),
      readFileSync(new URL(name, import.meta.url), "utf8"),
    ]),
  );
  const p = spawnSync(
    "ssh",
    [
      "-T",
      "-oBatchMode=yes",
      "-oConnectTimeout=10",
      host,
      `taskset -c 8-15 podman exec -i ${container} taskset -c 8-15 python3 serial.py ${scenario}`,
    ],
    { input: JSON.stringify(bundle), encoding: "utf8", timeout: 105000 },
  );
  if (p.stdout) process.stdout.write(p.stdout);
  const expected =
    scenario === "win-conformance" ? "protocol conformance win32" : scenario;
  if (p.status !== 0 || !p.stdout.includes(`out PASS ${expected}\n`)) {
    console.error(
      `NOT-VERIFIED: ${p.error?.message ?? (p.stdout?.includes("NOT-VERIFIED") ? `Guest refused ${scenario}` : p.stderr?.slice(-450) || "missing receipt")}`,
    );
    return p.status || 1;
  }
  return 0;
}
