import { createConnection } from "node:net";
import type { FeatureModule } from "../contract.ts";

/**
 * Reports the state of this session to the herdr terminal manager, which has no built-in detection for numaru.
 * Does nothing outside a herdr pane or in sessions without a terminal screen.
 */
export const herdr: FeatureModule = {
  name: "herdr",
  setup(api) {
    const { HERDR_ENV, HERDR_SOCKET_PATH: socketPath, HERDR_PANE_ID: paneId } = process.env;
    if (HERDR_ENV !== "1" || !socketPath || !paneId) return;

    let seq = Date.now() * 1000;
    let queue: Promise<void> = Promise.resolve();
    // One request at a time, in order. An unreachable herdr never fails or holds up the session.
    const send = (method: string, params: Record<string, unknown> = {}): Promise<void> => {
      const id = ++seq;
      const request = {
        id: `numaru:${id}`,
        method,
        params: { pane_id: paneId, source: "user:numaru", agent: "numaru", seq: id, ...params },
      };
      queue = queue.then(
        () =>
          new Promise<void>((resolve) => {
            const socket = createConnection(socketPath);
            const finish = () => {
              clearTimeout(timer);
              socket.destroy();
              resolve();
            };
            const timer = setTimeout(finish, 500);
            socket.on("error", finish);
            socket.on("end", finish);
            socket.on("data", finish);
            socket.on("connect", () => socket.write(`${JSON.stringify(request)}\n`));
          }),
      );
      return queue;
    };

    let active = false;
    let running = false;
    let prompts = 0;
    let last = "";
    const publish = () => {
      if (!active) return;
      const state = prompts > 0 ? "blocked" : running ? "working" : "idle";
      if (state === last) return;
      last = state;
      void send("pane.report_agent", { state });
    };

    api.on("session_start", (_event, context) => {
      active = context.mode === "tui";
      running = !context.session.isIdle();
      publish();
    });
    api.on("agent_start", () => {
      running = true;
      publish();
    });
    // agent_end may be followed by a retry or a continuation; agent_settled is final.
    api.on("agent_settled", () => {
      running = false;
      publish();
    });
    api.on("ui_prompt_start", () => {
      prompts++;
      publish();
    });
    api.on("ui_prompt_end", () => {
      prompts = Math.max(0, prompts - 1);
      publish();
    });
    api.on("session_shutdown", async (event) => {
      if (active && event.reason === "quit") await send("pane.release_agent");
      active = false;
    });
  },
};
