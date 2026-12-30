import { redactSecrets } from "../core/secrets.ts";
import { text, type Store } from "./db.ts";
import { answer } from "./errors.ts";
import { findMessage, type Sender, type SendRequest, type Sent } from "./messages.ts";

type Outbound = { readonly sender: Sender; readonly sent: Extract<Sent, { kind: "ok" }> };

// Only durable IDs belong in a notice, never a supplied address, display name or message.
const label = (id: string) => /^[\w.-]{1,128}$/.test(id) ? redactSecrets(id).text : "[hidden]";

export async function notifyOpeners(store: Store, { sender, sent }: Outbound, deliver: (notice: SendRequest) => Promise<Sent>): Promise<void> {
  const child = sender.node;
  const parents = await store.read((tx) => {
    const cause = sender.cause && findMessage(tx, sender.cause)?.origin;
    if (cause && "session" in cause && cause.notice) return [];
    const chain = new Set<string>();
    let current = child;
    for (;;) {
      const parent = text(tx.one("SELECT created_by FROM sessions WHERE id = ?", current)?.created_by);
      if (!parent || parent === child || chain.has(parent)) break;
      if (parent === sent.thread_id) return [];
      chain.add(parent);
      current = parent;
    }
    return chain;
  });
  const notice = sent.delivery_id;
  for (const target of parents) {
    const request: SendRequest = {
      sender: { principal: sender.principal, node: child, actor: label(child), origin: { session: label(child), notice } },
      target,
      mode: "follow_up",
      key: `notice:${notice}:${target}`,
      body: `Child session ${label(child)} sent delivery ${notice} to session ${label(sent.thread_id)}. Informational only; no reply needed.`,
    };
    await answer(() => deliver(request));
  }
}
