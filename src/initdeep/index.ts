// Says once in a while that the AGENTS.md files of a project are missing or out of date, and how to write them.
// It is one line and never a question: a question at the start would hold up a session nobody is watching.
import { join } from "node:path";
import type { FeatureModule } from "../contract.ts";
import { isRecord, readJsonFile, writePrivateFile } from "../core/private-files.ts";
import { propose, reasonOf, repository, type Repository } from "./measure.ts";

const restMs = 7 * 86_400_000;

interface Memory {
  off?: boolean;
  /** Nothing is said before this time. */
  quietUntil?: number;
  /** Commit at which it was last said. */
  head?: string;
}

export const initDeep: FeatureModule = {
  name: "initdeep",
  setup(api, shared) {
    const folder = join(shared.configRoot(), "init-deep-advisor");
    const everywhere = "everywhere";
    const read = (name: string): Memory => {
      try {
        const value = readJsonFile(join(folder, `${name}.json`));
        return isRecord(value) ? value : {};
      } catch {
        return {};
      }
    };
    const write = (name: string, value: Memory) => writePrivateFile(join(folder, `${name}.json`), JSON.stringify(value));

    async function look(repo: Repository, now: number): Promise<string | undefined> {
      const memory = read(repo.id);
      if (read(everywhere).off || memory.off || now < (memory.quietUntil ?? 0) || memory.head === repo.head) return undefined;
      const proposal = await propose(repo, now);
      if (proposal === undefined) return undefined;
      // Written before it is said, so that a crash does not repeat it at every start.
      write(repo.id, { ...memory, head: repo.head, quietUntil: now + restMs });
      api.emit("init_deep_proposed", proposal);
      return `AGENTS.md tells agents how a project is built and what its rules are. Here ${reasonOf(proposal)}. /init-deep writes them. No more of this: /init-deep-advisor off (this project) or off everywhere.`;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    api.on("session_start", (event, context) => {
      if (event.reason !== "startup" || context.mode !== "tui" || !context.ui.hasUI) return;
      timer = setTimeout(() => {
        void (async () => {
          const repo = await repository(context.cwd);
          const text = repo && (await look(repo, Date.now()));
          if (text && timer) context.ui.notify(text, "info");
        })().catch((error: unknown) => api.emit("init_deep_failed", { error: String(error) }));
      }, 300);
      timer.unref();
    });
    api.on("session_shutdown", () => {
      clearTimeout(timer);
      timer = undefined;
    });

    api.registerCommand("init-deep-advisor", {
      description: "Whether numaru may say that AGENTS.md files are missing or out of date: on, off, on everywhere, off everywhere. Without a word it measures now.",
      async run(args, context) {
        const say = (text: string, type: "info" | "warning" = "info") => context.ui.notify(text, type);
        const words = args.trim().toLowerCase().split(/\s+/).filter(Boolean);
        const all = words[1] === everywhere;
        if (words.length > (all ? 2 : 1) || (words[0] !== undefined && words[0] !== "on" && words[0] !== "off")) {
          say("Usage: /init-deep-advisor [on|off] [everywhere]", "warning");
          return;
        }
        const repo = await repository(context.cwd);
        if (words[0] !== undefined && (all || repo)) {
          write(all ? everywhere : repo!.id, { off: words[0] === "off" });
          say(`The hint about AGENTS.md is ${words[0]} ${all ? "in every project" : "in this project"}.`);
          return;
        }
        if (!repo) {
          say("This folder is not in a git repository with a commit, so nothing can be measured.", "warning");
          return;
        }
        const proposal = await propose(repo);
        const state = read(everywhere).off ? "off everywhere" : read(repo.id).off ? "off in this project" : "on";
        say(`${proposal ? `${reasonOf(proposal)}. /init-deep writes them.` : "The AGENTS.md files are up to date."} The hint is ${state}.`);
      },
    });
  },
};
