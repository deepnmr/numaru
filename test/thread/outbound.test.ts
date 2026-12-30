import { expect, test } from "bun:test";
import { createGateway } from "../../src/thread/gateway.ts";
import { findMessage } from "../../src/thread/messages.ts";
import { envelope } from "../../src/thread/receiver.ts";
import { errorOf, ok, saveSession, world } from "./support.ts";

function setup() {
  const { store, dir, end } = world();
  const caller = () => ({ session: "child", principal: "session:child", actor: "private-name", cwd: dir });
  const threads = createGateway({ store, agentDir: dir, caller, wakes: () => false });
  return { threads, store, dir, end };
}

test("close rejects wait_ms without explicit graceful before looking up a target", async () => {
  const { threads, end } = setup();
  try {
    expect(errorOf(await threads.close({ thread: "missing", wait_ms: 100 }))).toMatchObject({ code: "invalid_arguments" });
    expect(errorOf(await threads.close({ thread: "missing", force: true, graceful: false, wait_ms: 1 }))).toMatchObject({ code: "invalid_arguments" });
  } finally {
    end();
  }
});

test("child sends report only delivery metadata once per opener, skipping direct replies, failures and cycles", async () => {
  const { threads, store, dir, end } = setup();
  try {
    saveSession(dir, "parent", { cwd: "/elsewhere" });
    saveSession(dir, "peer", { cwd: dir, name: "private-alias" });
    await store.write((tx) => {
      for (const [id, parent] of [["child", "parent"], ["parent", "root"], ["root", "child"]] as const) {
        tx.run("INSERT INTO sessions(id, created_by, launch, opened_at) VALUES (?, ?, '{}', ?)", id, parent, store.now());
      }
    });
    const args = { thread: "private-alias", message: "private-body", idempotency_key: "private-key" };
    const sent = ok(await threads.send(args));
    expect(ok(await threads.send(args)).deduplicated).toBe(true);
    expect(errorOf(await threads.send({ ...args, message: "conflict" }))).toMatchObject({ code: "idempotency_conflict" });
    ok(await threads.send({ thread: "parent", all_scope: true, message: "direct" }));
    const rows = await store.read((tx) => tx.all("SELECT id, target FROM messages WHERE target != 'peer' ORDER BY target, seq"));
    expect(rows.map((row) => row.target)).toEqual(["parent", "parent", "root"]);
    const notice = await store.read((tx) => findMessage(tx, String(rows[0]?.id)));
    if (!notice) throw new TypeError("Missing parent notice");
    expect(notice.origin).toEqual({ session: "child", notice: sent.delivery_id });
    const rendered = envelope(notice, "follow_up", dir);
    expect(rendered).toContain(`notice=${sent.delivery_id}`);
    expect(rendered).toContain("peer");
    expect(rendered).not.toContain("private-");
    expect(rendered).not.toContain("thread_send");
  } finally {
    end();
  }
});
