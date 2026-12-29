import { expect, test } from "bun:test";
import { capped, plan, Refused, remoteRead, type Runner } from "../../src/delegate/remote.ts";
import type { DelegateService } from "../../src/services.ts";
import { fixture, gate } from "./support.ts";

const reads = (program: "gh" | "curl", ...args: string[]) => {
  try {
    plan({ program, args });
    return true;
  } catch (error) {
    if (!(error instanceof Refused)) throw error;
    return false;
  }
};

test("only reading gh and curl requests pass", () => {
  for (const args of [
    ["search", "code", "createTaskEngine", "--limit", "5", "--repo", "acme/tool"],
    ["repo", "view", "acme/tool", "--json", "description"],
    ["issue", "view", "12", "--repo", "acme/tool", "--comments"],
    ["release", "list", "--repo", "acme/tool"],
    ["api", "repos/acme/tool/contents/README.md", "--jq", ".content"],
    ["--version"],
  ])
    expect([args.join(" "), reads("gh", ...args)]).toEqual([args.join(" "), true]);
  for (const args of [
    ["api", "repos/acme/tool", "--method", "DELETE"],
    ["api", "repos/acme/tool/issues", "-f", "title=x"],
    ["api", "graphql", "-f", "query=x"],
    ["api", "https://attacker.example/x"],
    ["repo", "clone", "acme/tool"],
    ["pr", "merge", "3"],
    ["repo", "view", "--web"],
    ["search", "code", "a", "b"],
  ])
    expect([args.join(" "), reads("gh", ...args)]).toEqual([args.join(" "), false]);
  expect(reads("curl", "-sSL", "https://example.com/docs")).toBe(false);
  expect(reads("curl", "-s", "-L", "--max-time", "20", "https://example.com/docs")).toBe(true);
  for (const args of [
    ["--request", "POST", "https://example.com"],
    ["-o", "out.html", "https://example.com"],
    ["--output", "out.html", "https://example.com"],
    ["-O", "https://example.com/a"],
    ["--data", "x=1", "https://example.com"],
    ["-T", "secret.txt", "https://example.com"],
    ["-K", "config", "https://example.com"],
    ["http://example.com"],
    ["https://a.example", "https://b.example"],
    ["file:///etc/passwd"],
  ])
    expect([args.join(" "), reads("curl", ...args)]).toEqual([args.join(" "), false]);
});

const publicIp = async () => [{ address: "93.184.215.14", family: 4 }];
const marker = "\u001eremote-read:";

test("curl runs without a shell or its config, pinned to a public address, and follows only public https redirects", async () => {
  const seen: (readonly string[])[] = [];
  const answers = [`moved${marker}301 https://docs.example.org/b`, `<p>page</p>${marker}200 `];
  const run: Runner = async (program, args) => {
    expect(program).toBe("curl");
    seen.push(args);
    return { stdout: answers.shift() ?? "", stderr: "" };
  };
  const text = await remoteRead({ program: "curl", args: ["-s", "-L", "https://example.com/a"] }, "/work", undefined, run, publicIp);
  expect(text).toBe("<p>page</p>");
  expect(seen).toHaveLength(2);
  expect(seen.flat().some((arg) => arg.includes("\0"))).toBe(false);
  expect(seen[0]![0]).toBe("--disable");
  expect(seen[0]).not.toContain("-L");
  expect(seen[0]).toContain("example.com:443:93.184.215.14");
  expect(seen[1]).toContain("https://docs.example.org/b");
  expect(seen[1]).toContain("docs.example.org:443:93.184.215.14");

  const once: Runner = async () => ({ stdout: `${marker}302 https://example.com/next`, stderr: "" });
  expect(await remoteRead({ program: "curl", args: ["https://example.com/a"] }, "/work", undefined, once, publicIp)).toContain("moved to https://example.com/next; add -L");
});

test("no request reaches a private address, also not by a name, a redirect or a GitHub host", async () => {
  const run: Runner = async () => ({ stdout: "secret", stderr: "" });
  const refused = (promise: Promise<string>) => expect(promise).rejects.toThrow("not a public address");
  await refused(remoteRead({ program: "curl", args: ["https://127.0.0.1/"] }, "/work", undefined, run, publicIp));
  await refused(remoteRead({ program: "curl", args: ["https://localhost/"] }, "/work", undefined, run, publicIp));
  await refused(remoteRead({ program: "curl", args: ["https://intranet.example/"] }, "/work", undefined, run, async () => [{ address: "10.1.2.3", family: 4 }]));
  await refused(remoteRead({ program: "curl", args: ["https://[::1]/"] }, "/work", undefined, run, publicIp));
  const toPrivate: Runner = async () => ({ stdout: `${marker}302 https://192.168.1.1/admin`, stderr: "" });
  await refused(remoteRead({ program: "curl", args: ["-L", "https://example.com/"] }, "/work", undefined, toPrivate, publicIp));
  const toPlain: Runner = async () => ({ stdout: `${marker}302 http://example.com/`, stderr: "" });
  await expect(remoteRead({ program: "curl", args: ["-L", "https://example.com/"] }, "/work", undefined, toPlain, publicIp)).rejects.toThrow("leaves https");
  await refused(remoteRead({ program: "gh", args: ["api", "user", "--hostname", "ghe.corp"] }, "/work", undefined, run, async () => [{ address: "172.20.0.5", family: 4 }]));
  const gh: Runner = async (program, args) => ({ stdout: `${program} ${args.join(" ")}`, stderr: "" });
  expect(await remoteRead({ program: "gh", args: ["repo", "view", "acme/tool"] }, "/work", undefined, gh, publicIp)).toBe("gh repo view acme/tool");
});

test("a long answer keeps its head and says that it was cut", () => {
  const text = capped(Array.from({ length: 3000 }, (_, at) => `row ${at}`).join("\n"));
  expect(text.startsWith("row 0\nrow 1\n")).toBe(true);
  expect(text).toContain("[truncated: 1999 of 3000 lines");
  expect(text).not.toContain("row 2999");
  expect(Buffer.byteLength(capped("x".repeat(80_000)))).toBeLessThanOrEqual(50 * 1024);
});

test("no other program is started, whatever its arguments", () => {
  for (const program of ["sh", "/bin/sh", "git", "GH", "curl ", "", "./gh"]) {
    expect(() => plan({ program: program as "gh", args: ["--version"] })).toThrow("not one of its programs");
    expect(() => plan({ program: program as "gh", args: ["repo", "view", "a/b"] })).toThrow("not one of its programs");
  }
});

test("remote_read asks the shell rules of the session first and runs nothing they deny or nobody confirms", async () => {
  const verdicts: string[] = [];
  let action: "allow" | "ask" | "deny" = "deny";
  const fake = fixture({
    name: "guard",
    setup(_api, shared) {
      shared.provide("guard", {
        shellVerdict: (command: string) => {
          verdicts.push(command);
          return { action, reason: "by rule" };
        },
      });
    },
  });
  const done = gate<string>(),
    started = gate<void>();
  try {
    expect((await fake.call("remote_read", { program: "curl", args: ["https://example.com/"] })).isError).toBe(true);
    expect(verdicts).toEqual([]);
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    fake.shared.service<DelegateService>("delegate").start({ prompt: "reader", agent: "explore" });
    await started.promise;
    const said = async (args: string[]) => ((await fake.call("remote_read", { program: "curl", args })) as { content: { text: string }[] }).content[0]!.text;
    expect(await said(["-A", "a b", "https://example.com/"])).toBe("Command denied: by rule");
    expect(verdicts).toEqual(["curl -A 'a b' https://example.com/"]);
    action = "ask";
    expect(await said(["https://example.com/"])).toContain("requires confirmation with a screen");
    fake.hasUI = true;
    expect(await said(["https://example.com/"])).toContain("Command refused");
    expect(await said(["-o", "f", "https://example.com/"])).toContain("-o is not a reading flag");
    expect(verdicts).toHaveLength(3);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});

test("a read-only helper gets remote_read when the session has it, and it is not blocked while the helper reads", async () => {
  const fake = fixture(),
    done = gate<string>(),
    started = gate<void>();
  try {
    fake.activeTools = ["read", "bash", "web_search", "remote_read"];
    fake.childScript = () => {
      started.resolve();
      return done.promise;
    };
    fake.shared.service<DelegateService>("delegate").start({ prompt: "reader", agent: "explore" });
    await started.promise;
    expect(fake.children[0]?.options.tools).toEqual(["web_search", "remote_read"]);
    expect(fake.children[0]?.options.instructions).toContain("remote_read");
    expect(await fake.fire("tool_call", { toolName: "remote_read", toolCallId: "r", input: { program: "gh", args: ["--version"] } })).toEqual([undefined]);
  } finally {
    done.resolve("");
    fake.dispose();
  }
});
