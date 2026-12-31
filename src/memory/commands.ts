// The commands a person uses on the memory. What they show goes to the screen, never into the conversation.
import { cpSync, existsSync, readdirSync, readFileSync, renameSync, rmSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import type { Api, Context, Shared } from "../contract.ts";
import { isLocked } from "../core/lock.ts";
import { isRecord } from "../core/private-files.ts";
import { cut, foldCase } from "../core/rank.ts";
import { ackAgreement, addAgreement, agreementsPath, cleanText, dropAgreement, explainAgreement, listAgreements, readLedger, renderLedger, textProblem, type Agreement } from "./agreements.ts";
import { isNote, sessionTrailer, systemFiles, systemSize, writerTrailer } from "./compile.ts";
import { audit, pack, rankConversations, readUsage, recent } from "./dream.ts";
import { FactsQueue, factsReport } from "./facts.ts";
import { MemoryError, maskSecrets, parseFile, repoPath, scalar, shortHash, shortSha } from "./files.ts";
import type { Host } from "./index.ts";
import { Journal, SessionFile } from "./journal.ts";
import { findPerson, observationLine, parseCard, people, relations, sections } from "./people.ts";
import { askPersona, initRequest, rememberRequest, unknownAnswer } from "./prompts.ts";
import { redactUrl, removeLock } from "./repo.ts";
import { partOf, type Part, type Reserved } from "./schedule.ts";

interface Parsed {
  words: string[];
  flags: Map<string, string | true>;
}
/** Splits at spaces, keeps quoted text together, and takes `--name value`, `--name=value` or a plain `--name`. */
export function parseArgs(text: string, plain: readonly string[] = []): Parsed {
  const pieces = [...text.matchAll(/(--[a-z-]+=)?(?:"([^"]*)"|'([^']*)'|(\S+))/g)].map((match) => (match[1] ?? "") + (match[2] ?? match[3] ?? match[4] ?? ""));
  const parsed: Parsed = { words: [], flags: new Map() };
  for (let i = 0; i < pieces.length; i++) {
    const [, name, value] = /^--([a-z-]+)(?:=([\s\S]*))?$/.exec(pieces[i]!) ?? [];
    if (!name) parsed.words.push(pieces[i]!);
    else if (value !== undefined) parsed.flags.set(name, value);
    else if (plain.includes(name) || pieces[i + 1] === undefined || pieces[i + 1]!.startsWith("--")) parsed.flags.set(name, true);
    else parsed.flags.set(name, pieces[++i]!);
  }
  return parsed;
}
const known = (parsed: Parsed, ...names: string[]) => {
  for (const name of parsed.flags.keys()) if (!names.includes(name)) throw new MemoryError(`Unknown option --${name}.`);
};
const listFlag = (parsed: Parsed, name: string): string[] | undefined => {
  const value = parsed.flags.get(name);
  if (value === undefined) return undefined;
  const items = value === true ? [] : value.split(",").map((item) => item.trim()).filter(Boolean);
  if (items.length === 0) throw new MemoryError(`--${name} needs a value.`);
  return [...new Set(items)];
};
const countFlag = (parsed: Parsed, name: string): number | undefined => {
  const value = parsed.flags.get(name);
  if (value === undefined) return undefined;
  if (!/^[1-9]\d*$/.test(String(value))) throw new MemoryError(`--${name} needs a whole number above 0.`);
  return Number(value);
};

/** Registers the commands and returns what /reflect does, for the feature that owns that command. */
export function registerCommands(api: Api, shared: Shared, host: Host): (args: string) => string {
  type Run = (args: string, context: Context) => Promise<string | undefined> | string | undefined;
  const command = (name: string, description: string, run: Run) =>
    api.registerCommand(name, {
      description,
      async run(args, context) {
        try {
          const text = await run(args.trim(), context);
          if (text) context.ui.notify(text);
        } catch (error) {
          context.ui.notify(error instanceof Error ? error.message : String(error), "error");
        }
      },
    });
  const existing = () => {
    const repo = host.repo();
    if (!repo.exists() || !repo.head()) throw new MemoryError(`This project has no memory yet (${repo.dir}). It starts with the first thing you save, or with /init.`);
    return repo;
  };
  const booked = (what: string, result: string | (Reserved & { recovered?: string })): string => {
    if (typeof result === "string") return `No ${what}: ${result}.`;
    const { recovered, ...rest } = result;
    if (recovered) return `${booked(what, rest)} The run before, ${recovered}, had stopped without finishing; it was settled first.`;
    if (result.status === "active") {
      // A job that could not even start has already been settled.
      const ended = host.tidy().results().find((item) => item.id === result.run.id);
      return ended && ended.outcome !== "merged" && ended.outcome !== "no_changes" ? `The ${what} could not start: ${ended.detail ?? ended.reason}` : `The ${what} has started in the background (${result.run.id}).`;
    }
    if (result.status === "busy" || result.status === "unchanged_system") return `No ${what}: ${result.status === "busy" ? "another memory job is at work" : "system/ is as the last one left it"}.`;
    return result.status === "pending" ? `Another memory job is running; the ${what} comes next.` : `Memory jobs are paused until ${result.nextProbeAt}.`;
  };
  const parts = (names: readonly string[]): Part[] =>
    names.flatMap((name) => {
      const window = new Journal(host.repo().runtime, name).window();
      return window ? [partOf(window)] : [];
    });

  command("memory", "Show what the memory of this project holds. unlock [--force] removes a git lock a crash left behind.", async (args, context) => {
    const repo = existing();
    const parsed = parseArgs(args, ["force"]);
    known(parsed, "force");
    if (parsed.words[0] === "unlock") {
      const locks = readdirSync(join(repo.dir, ".git"), { recursive: true }).map(String).filter((name) => name.endsWith(".lock"));
      if (locks.length === 0) return "No git lock is left behind.";
      const busy = isLocked(join(repo.runtime, "locks", "write"));
      const seen = locks.map((name) => {
        const { ino, mtimeMs } = statSync(join(repo.dir, ".git", name));
        return { path: join(repo.dir, ".git", name), ino, changedAt: mtimeMs };
      });
      const young = seen.filter(({ changedAt }) => Date.now() - changedAt < 60_000);
      const active = host.tidy().schedule.state().active;
      if (busy || young.length > 0 || active) return `Kept: ${busy ? "a session is writing" : active ? "a memory job is running" : "the lock is younger than a minute"}. Try again later.`;
      const ask = `${locks.join(", ")} in ${repo.dir}/.git. Remove it only when no git command works on this memory.`;
      if (parsed.flags.get("force") !== true && !(context.ui.hasUI && (await context.ui.confirm("Remove the git lock?", ask)))) return `Kept: ${ask} Without a screen, add --force.`;
      // The question may have stood for long: only what was looked at goes.
      const kept = isLocked(join(repo.runtime, "locks", "write")) ? locks : locks.filter((_name, i) => !removeLock(seen[i]!));
      const removed = locks.filter((name) => !kept.includes(name));
      return [...(removed.length ? [`Removed ${removed.join(", ")}.`] : []), ...(kept.length ? [`Kept ${kept.join(", ")}: in use since it was checked.`] : [])].join(" ");
    }
    if (parsed.words.length > 0) throw new MemoryError("Usage: /memory [unlock [--force]]");
    const head = repo.head()!;
    const dirty = repo.status();
    const paths = [...repo.tree(head).keys()].sort();
    const names = (title: string, list: string[]) => (list.length ? ["", title, ...list.map((path) => `- ${path}`)] : []);
    return [
      `Memory ${repo.id} at ${shortSha(head)}${dirty.length ? `, ${dirty.length} uncommitted changes` : ""}`,
      repo.dir,
      ...systemFiles(repo, head).flatMap(([path, text]) => {
        try {
          const { header, body } = parseFile(text);
          return ["", `${path} - ${header.description}`, body.trimEnd()];
        } catch {
          return ["", `${path} - its header is damaged`];
        }
      }),
      ...names("Notes", paths.filter(isNote)),
      ...names("Files", paths.filter((path) => !/^(?:system|skills)\//.test(path) && !isNote(path))),
      ...names("Skills", paths.filter((path) => path.startsWith("skills/"))),
      ...(dirty.length ? ["", "Not committed", ...dirty] : []),
    ].join("\n");
  });

  const steps = ["status", "init", "sync", "repair", "reset", "backup", "restore", "diff", "tokens", "adopt"];
  const backups = () => {
    const { root } = host.repo();
    return existsSync(root) ? readdirSync(root).filter((name) => name.startsWith("backup-")).sort() : [];
  };
  const backup = (): string => {
    const repo = host.repo();
    const stamp = new Date().toISOString().replace(/[-:]/g, "").slice(0, 15);
    let name = `backup-${stamp}`;
    for (let n = 2; existsSync(join(repo.root, name)); n++) name = `backup-${stamp}-${n}`;
    cpSync(repo.dir, join(repo.root, name), { recursive: true });
    return name;
  };
  const idle = () => {
    if (host.tidy().schedule.state().active) throw new MemoryError("A memory job is running. Wait until it is done.");
  };
  command("memfs", `Look after the memory repository: ${steps.join(", ")}.`, async (args, context) => {
    const parsed = parseArgs(args, ["force"]);
    known(parsed, "force");
    const [step, name] = parsed.words;
    if (step === "init") {
      if (host.repo().exists()) return `The memory is there already: ${host.repo().dir}`;
      return `Created ${host.ensure().dir}`;
    }
    if (!step || !steps.includes(step)) throw new MemoryError(`Usage: /memfs <${steps.join("|")}>`);
    if (step === "restore") {
      const all = backups();
      if (all.length === 0) throw new MemoryError("There is no backup.");
      const wanted = name ?? (await context.ui.select("Restore which backup?", all));
      if (wanted === undefined) return "Nothing was changed.";
      if (!all.includes(wanted)) throw new MemoryError(`No such backup. There are: ${all.join(", ")}`);
      idle();
      const repo = host.repo();
      const before = repo.exists() ? backup() : undefined;
      repo.lock(() => {
        // The copy is complete before the old folder goes.
        const fresh = `${repo.dir}.new`;
        rmSync(fresh, { recursive: true, force: true });
        cpSync(join(repo.root, wanted), fresh, { recursive: true });
        rmSync(repo.dir, { recursive: true, force: true });
        renameSync(fresh, repo.dir);
        repo.prepare();
      });
      host.showAgain();
      return `Restored ${wanted}.${before ? ` The state before is in ${before}.` : ""}`;
    }
    const repo = existing();
    switch (step) {
      case "status": {
        const dirty = repo.status();
        const url = repo.mirrorUrl();
        const usage = Object.entries(readUsage(repo.runtime, "skills"));
        return [
          `Memory ${repo.id}`,
          `folder: ${repo.dir}`,
          `commit: ${shortSha(repo.head()!)}`,
          `state: ${dirty.length ? `${dirty.length} uncommitted changes` : "clean"}`,
          `copy: ${url ? `${redactUrl(url)}, ${repo.ahead()} commits not there yet` : "none"}`,
          ...dirty,
          ...(usage.length ? ["skills read:", ...usage.map(([skill, { count, lastUsedAt }]) => `  ${skill}: ${count}, last ${lastUsedAt}`)] : []),
        ].join("\n");
      }
      case "sync": {
        if (!repo.mirrorUrl()) throw new MemoryError("No copy is set up. Use /memory-repository set <url>.");
        const problem = repo.push(60_000);
        if (problem) throw new MemoryError(`The copy could not be updated: ${problem}`);
        return "The copy is up to date.";
      }
      case "repair": {
        repo.prepare();
        const fixed: string[] = [];
        const written = repo.write(() => {
          const changes = new Map<string, string>();
          for (const path of [...repo.tree(repo.head()!).keys()].filter((item) => /^skills\/[^/]+\/SKILL\.md$/.test(item))) {
            const text = repo.read(path) ?? "";
            // Without a name the skill would be left out of the catalog.
            if (/^---\n[\s\S]*?^name:/m.test(text) || !text.startsWith("---\n")) continue;
            changes.set(path, text.replace("---\n", `---\nname: ${scalar(path.split("/")[1]!)}\n`));
            fixed.push(path);
          }
          return changes;
        }, "fix: name skills");
        const issues = audit(repo.dir);
        return [`Settings and the commit check were written again.`, ...(written ? [`Named: ${fixed.join(", ")}`] : []), ...issues.map((issue) => `${issue.code} ${issue.path}: ${issue.detail}`)].join("\n");
      }
      case "reset": {
        idle();
        if (context.ui.hasUI) {
          if (!(await context.ui.confirm("Start the memory over?", `${repo.dir} is emptied and begins a new history. A backup is made first.`))) return "Nothing was changed.";
        } else if (parsed.flags.get("force") !== true) throw new MemoryError("Without a screen, /memfs reset needs --force.");
        const kept = backup();
        repo.lock(() => rmSync(repo.dir, { recursive: true, force: true }));
        host.ensure();
        host.showAgain();
        return `The memory starts over. The old one is in ${join(repo.root, kept)}.`;
      }
      case "backup":
        return `Copied to ${join(repo.root, backup())}`;
      case "diff":
        return maskSecrets(repo.run(["diff", "HEAD"]).stdout.trim() || repo.status().join("\n")) || "Nothing is uncommitted.";
      case "adopt": {
        idle();
        const conversation = context.session.id();
        const taken = repo.adopt(conversation ? { "Numaru-Adopted-By": conversation } : {});
        if (!taken) return "Nothing is uncommitted.";
        host.showAgain();
        return `Committed ${shortSha(taken.sha)}: ${taken.paths.join(", ")}. The memory can be written again.`;
      }
      default: {
        const { total, files } = systemSize(systemFiles(repo, repo.head()!));
        return [`system/ has about ${total} tokens (four bytes count as one)`, ...files.map((file) => `${String(file.tokens).padStart(7)}  ${file.path}`)].join("\n");
      }
    }
  });

  command("remember", "Have the agent keep something in its long-term memory.", (text, context) => {
    if (!text) throw new MemoryError("Usage: /remember <text>");
    context.session.sendUserMessage(`${rememberRequest}\n\n${text}`);
    return undefined;
  });
  command("init", "Create the memory of this project and have the agent fill it.", (_args, context) => {
    if (host.repo().exists()) throw new MemoryError(`The memory exists already (${host.repo().dir}). See it with /memory.`);
    context.session.sendUserMessage(initRequest(host.ensure().dir));
    return undefined;
  });
  command("recompile", "Show the agent the present state of its memory from the next request on.", () => {
    host.showAgain();
    return "From the next request on, the prompt shows the memory as it is now.";
  });
  command("memory-repository", "Keep a copy of the memory elsewhere: set <url>, unset, status or push. The copy is only written to.", async (args) => {
    const [step, url] = parseArgs(args).words;
    const repo = existing();
    const now = repo.mirrorUrl();
    if (step === "set") {
      if (!url || url.startsWith("-") || /^ext::/i.test(url)) throw new MemoryError("Usage: /memory-repository set <url>");
      repo.run(["config", "--local", "numaru.mirror", url.replace(/\/+$/, "")]);
      const problem = repo.push(10_000);
      return problem ? `The copy goes to ${redactUrl(url)}, but the first push failed: ${problem}\nIt is tried again after every commit.` : `The copy goes to ${redactUrl(url)} and is up to date.`;
    }
    if (step === "unset") {
      repo.run(["config", "--local", "--unset-all", "numaru.mirror"], { accept: "any" });
      return "No copy is kept any more. What is there already stays there.";
    }
    if (step !== "status" && step !== "push") throw new MemoryError("Usage: /memory-repository <set <url>|unset|status|push>");
    if (!now) throw new MemoryError("No copy is set up. Use /memory-repository set <url>.");
    if (step === "push") {
      const problem = repo.push(60_000);
      if (problem) throw new MemoryError(`The push failed: ${problem}`);
      return "The copy is up to date.";
    }
    const log = existsSync(repo.mirrorLog) ? readFileSync(repo.mirrorLog, "utf8").trim().split("\n").slice(-20) : [];
    return [`copy: ${redactUrl(now)}`, `commits not there yet: ${repo.ahead()}`, ...log].join("\n");
  });

  command("sleeptime", "Show how the memory works in the background and what it did last.", () => {
    const { reflection, facts, dream, nudge, people: persons, soul } = host.settings();
    const repo = host.repo();
    const { active, pending, park } = host.tidy().schedule.state();
    const [last] = host.tidy().results();
    const on = (value: boolean) => (value ? "on" : "off");
    return [
      `Memory ${repo.id}`,
      `reflection: ${on(reflection.enabled)}, after ${reflection.trigger.stepCount || "no number of"} answers, after compaction ${on(reflection.trigger.onCompaction)}, category ${reflection.category}, at most ${reflection.timeoutMinutes} min, sandbox ${reflection.sandbox}`,
      `facts: ${on(facts.enabled)}, every ${facts.debounceSettles} answers, model ${facts.model || "of category quick"}`,
      `dream: ${on(dream.enabled)}, after ${dream.idleMinutes} quiet min, at most every ${dream.minHoursBetween} h, at the end of a session ${on(dream.shutdownLaunch)}, up to ${dream.autoSelectMax} conversations and ${dream.autoSelectMaxChars} bytes`,
      `reminder to save: ${on(nudge.enabled)}, after ${nudge.everyUserTurns} requests`,
      `people: ${on(persons.enabled)}, ${persons.maxEntries} lines of ${persons.maxEntryChars} characters; notice when who I am changes: ${on(soul.editNotice)}`,
      `running: ${active ? `${active.id} (${active.request.trigger})` : "nothing"}${pending ? `, waiting: ${pending.request.trigger}` : ""}${park.parkedAt ? `, automatic runs paused since ${park.parkedAt}` : ""}`,
      `last: ${last ? `${last.id} (${last.trigger}) ${last.outcome} at ${last.finishedAt}${last.detail ? `: ${last.detail}` : ""}` : "nothing yet"}`,
      `Change it in ${api.settings.path()} under "memory". Run now: /reflect, /dream, /facts retry.`,
    ].join("\n");
  });

  const reflect = (args: string): string => {
    if (!host.settings().reflection.enabled) throw new MemoryError("Reflection is turned off (memory.reflection.enabled).");
    const parsed = parseArgs(args);
    known(parsed, "recent", "conversation");
    const current = host.conversation();
    const count = countFlag(parsed, "recent");
    const names = listFlag(parsed, "conversation") ?? (count ? recent(host.repo().runtime, count) : current ? [current] : []);
    const found = parts(names);
    if (found.length === 0) return "No reflection: these conversations hold nothing it has not seen.";
    const focus = parsed.words.join(" ");
    return booked("reflection", host.reflect({ parts: found, ...(focus ? { focus } : {}) }));
  };

  command("dream", "Tidy the memory across conversations: [--recent N | --conversation <ids> | --from transcript:<file>] [--to <file.md>] [focus].", (args, context) => {
    const parsed = parseArgs(args, ["auto"]);
    known(parsed, "auto", "recent", "conversation", "from", "to");
    if (["auto", "recent", "conversation", "from"].filter((name) => parsed.flags.has(name)).length > 1) throw new MemoryError("Use only one of --auto, --recent, --conversation and --from.");
    host.conversation();
    const repo = host.repo();
    const focus = parsed.words.join(" ") || undefined;
    const to = parsed.flags.get("to");
    if (to === true || (to !== undefined && !to.endsWith(".md"))) throw new MemoryError("--to needs a .md file of the memory.");
    const target = to === undefined ? undefined : repoPath(repo.dir, to, "--to");
    let chosen: Part[] | undefined;
    const count = countFlag(parsed, "recent");
    if (count) {
      const { dream } = host.settings();
      chosen = pack(rankConversations(repo.runtime, dream, host.conversation(), focus, recent(repo.runtime, count)), dream);
    }
    const names = listFlag(parsed, "conversation");
    if (names) chosen = parts(names);
    const from = parsed.flags.get("from");
    if (from !== undefined) {
      if (from === true || !from.startsWith("transcript:") || from.length < 12) throw new MemoryError("--from needs transcript:<session file>.");
      const file = resolve(context.cwd, from.slice(11));
      if (statSync(file).size > 64 * 1024 * 1024) throw new MemoryError("The session file is larger than 64 MiB.");
      const rows = new SessionFile().rows(file);
      if (rows.length === 0) throw new MemoryError("This is not a session file with messages.");
      const journal = new Journal(repo.runtime, `from-transcript-${shortHash(file, 12)}`);
      journal.add(rows);
      chosen = parts([journal.conversation]);
    }
    if (chosen?.length === 0) return "No dream: these conversations hold nothing it has not seen.";
    return booked("dream", host.dream("manual", { ...(focus ? { focus } : {}), ...(chosen ? { parts: chosen } : {}), ...(target ? { target } : {}) }));
  });

  command("search", "Find words in earlier sessions: <words or \"a phrase\"> [--include-hidden].", (args) => {
    const query = args.replace(/(^|\s)--include-hidden(?=\s|$)/, " ").trim();
    if (!query) throw new MemoryError('Usage: /search <words or "a phrase"> [--include-hidden]');
    const found = searchSessions(join(shared.agentDir(), "sessions"), query, query.length !== args.trim().length);
    if (found.length === 0) return `Nothing found for ${query}`;
    return [
      `${found.length}${found.length === 100 ? " or more" : ""} places for ${query}`,
      ...found.flatMap((hit, i) => [`${i + 1}. ${hit.at} ${hit.role} in session ${hit.session}`, `   ${hit.excerpt}`]),
    ].join("\n");
  });

  command("people", 'Show whom the memory knows: [name] [--all] [--ask "question"].', async (args, context) => {
    const { people: limits } = host.settings();
    if (!limits.enabled) throw new MemoryError("Records about people are turned off (memory.people.enabled).");
    const parsed = parseArgs(args, ["all"]);
    known(parsed, "all", "ask");
    const repo = existing();
    const everybody = people(repo);
    const links = relations(everybody, limits);
    const wanted = parsed.words.join(" ");
    if (!wanted) {
      const lines = everybody.flatMap((person) => [
        `${person.slug}  ${person.name}${person.aliases.length ? ` (${person.aliases.join(", ")})` : ""}`,
        ...links.filter((link) => link.from === person.slug).map((link) => `  - ${link.what}: ${link.to}${link.card ? "" : " (no card)"}`),
        ...parseCard(person.body, limits).problems.filter(() => person.slug !== "human").map((problem) => `  ! ${problem}`),
      ]);
      return [`${everybody.length} people`, ...lines].join("\n");
    }
    const person = findPerson(everybody, [wanted]);
    if (!person) {
      const near = everybody.map(({ slug }) => slug).filter((slug) => slug.includes(wanted.toLowerCase().slice(0, 3)));
      throw new MemoryError(`Nobody is called ${wanted}. ${(near.length ? near : everybody.map(({ slug }) => slug)).slice(0, 5).join(", ")}`);
    }
    const text = repo.read(`people/${person.slug}/observations.md`);
    const record = [parseCard(person.body, limits), text === undefined ? undefined : parseCard(parseFile(text).body, limits)];
    const question = parsed.flags.get("ask");
    if (question === true) throw new MemoryError('--ask needs a question, for example --ask "What does she work on?"');
    const observations = sections.flatMap((section) => {
      const entries = record.flatMap((card) => card?.observations[section] ?? []).filter(({ date }) => /\d/.test(date)).sort((a, b) => b.date.localeCompare(a.date));
      const shown = parsed.flags.has("all") && question === undefined ? entries : entries.slice(0, 20);
      return shown.length ? [`${section} (${entries.length})`, ...shown.map(observationLine)] : [];
    });
    const card = record[0]!.lines.map(({ prefix, text: line }) => `${prefix}: ${line}`);
    if (question === undefined)
      return [
        `${person.name} (${person.slug})${person.aliases.length ? `, also ${person.aliases.join(", ")}` : ""}`,
        person.path,
        ...card,
        ...links.filter((link) => link.from === person.slug || findPerson(everybody, [link.to])?.slug === person.slug).map((link) => `${link.from} - ${link.what}: ${link.to}`),
        ...observations,
      ].join("\n");
    const hits = [person.name, ...person.aliases].flatMap((name) => searchSessions(join(shared.agentDir(), "sessions"), `"${name}"`, false)).slice(0, 10).map((hit) => `${hit.at} ${hit.excerpt}`);
    if (card.length + observations.length + hits.length === 0) return unknownAnswer;
    const model = host.models("quick")?.[0];
    if (!model) return unknownAnswer;
    context.ui.setStatus("memory-ask", "Looking into the memory");
    try {
      const child = api.children.spawn({
        title: "people",
        tools: [],
        model,
        instructions: askPersona,
        prompt: maskSecrets(`${JSON.stringify({ person: person.name, question, card, observations, sessions: hits }, null, 1)}`),
      });
      const timer = setTimeout(() => child.cancel(), 120_000);
      const result = await child.result();
      clearTimeout(timer);
      return result.state === "completed" && result.text.trim() ? result.text.trim() : unknownAnswer;
    } finally {
      context.ui.setStatus("memory-ask", undefined);
    }
  });

  const agreementsUsage = "Usage: /agreements [list] | explain <id> [<session-id> <message-id>] | add [--project] <rule> | ack <id> | drop <id>";
  command("agreements", "Standing agreements with you and how often a break of each was recorded: list, explain <id> [<session-id> <message-id>], add [--project] <rule>, ack <id> resets a count, drop <id> removes one.", (args, context) => {
    const [verb = "list", ...rest] = args.split(/\s+/).filter(Boolean);
    const repo = existing();
    if (verb === "explain") {
      const [id = "", sessionId, messageId] = rest;
      if ((rest.length !== 1 && rest.length !== 3) || !/^[0-9a-f]{10}$/.test(id)) throw new MemoryError(agreementsUsage);
      const committed = repo.show(repo.head()!, agreementsPath);
      try {
        return explainAgreement(committed, id, sessionId && messageId ? { sessionId, messageId } : undefined);
      } catch {
        // The error may quote a line of the file.
        throw new MemoryError("The committed agreements cannot be read. /memory shows which file is damaged.");
      }
    }
    const before = repo.read(agreementsPath);
    const items = readLedger(before).items;
    if (verb === "list" && rest.length === 0) return listAgreements(items);
    let next: Agreement[] | undefined;
    if (verb === "add") {
      const project = rest[0] === "--project";
      const text = cleanText((project ? rest.slice(1) : rest).join(" "));
      const problem = textProblem(text);
      if (problem) throw new MemoryError(`${problem}.\n${agreementsUsage}`);
      next = addAgreement(items, text, project ? "project" : "global", new Date().toISOString().slice(0, 10));
    } else if ((verb === "ack" || verb === "drop") && rest.length === 1) {
      next = (verb === "ack" ? ackAgreement : dropAgreement)(items, rest[0]!);
      if (!next) throw new MemoryError(`No agreement has the id ${rest[0]}.`);
    } else throw new MemoryError(agreementsUsage);
    const session = context.session.id();
    const written = repo.write(() => new Map([[agreementsPath, renderLedger(before, next)]]), `/agreements ${verb}${verb === "add" ? "" : ` ${rest[0]}`}`, {
      [writerTrailer]: "human-command",
      ...(session ? { [sessionTrailer]: session } : {}),
    });
    host.showAgain();
    return `${written ? `Committed ${shortSha(written.sha)}.` : "Nothing needed to change."}\n${listAgreements(readLedger(repo.read(agreementsPath)).items)}`;
  });

  command("facts", "Show what waits for fact extraction; retry [--conversation <id>] lets stopped batches run again.", (args) => {
    const parsed = parseArgs(args);
    known(parsed, "conversation");
    const repo = host.repo();
    if (parsed.words.length === 0) return factsReport(repo);
    if (parsed.words.join(" ") !== "retry") throw new MemoryError("Usage: /facts [retry [--conversation <id>]]");
    const [conversation] = listFlag(parsed, "conversation") ?? [];
    const cleared = new FactsQueue(repo).retry(conversation);
    if (cleared === 0) return "Nothing had failed, so nothing was changed.";
    host.launchFacts();
    return `${cleared} ${cleared === 1 ? "batch runs" : "batches run"} again.`;
  });

  return (args) => {
    try {
      return reflect(args);
    } catch (error) {
      return error instanceof Error ? error.message : String(error);
    }
  };
}

interface Hit {
  session: string;
  at: string;
  role: string;
  excerpt: string;
  score: number;
}
/** Every word and phrase must occur. Early and long matches rank first, then the newest. */
export function searchSessions(dir: string, query: string, hidden: boolean, limit = 100): Hit[] {
  const quotes = (query.match(/"/g) ?? []).length;
  const normal = (text: string) => foldCase(text.replace(/\s+/g, " ").trim());
  // An unclosed quotation mark is an ordinary character.
  const terms = quotes % 2 === 1 ? query.split(/\s+/).map((text) => ({ text, phrase: false })) : [...query.matchAll(/"([^"]*)"|([^\s"]+)/g)].map((match) => ({ text: match[1] ?? match[2]!, phrase: match[1] !== undefined }));
  const needles = terms.map((term) => ({ ...term, text: normal(term.text) })).filter((term) => term.text);
  if (needles.length === 0 || !existsSync(dir)) return [];
  const hits: Hit[] = [];
  for (const name of readdirSync(dir, { recursive: true }).map(String)) {
    if (!name.endsWith(".jsonl")) continue;
    const file = join(dir, name);
    if (!hidden && existsSync(`${file}.archived`)) continue;
    let session = name;
    const seen = new Set<string>();
    let lines: string[];
    try {
      lines = readFileSync(file, "utf8").split("\n");
    } catch {
      continue;
    }
    for (const line of lines) {
      let entry: unknown;
      try {
        entry = JSON.parse(line);
      } catch {
        continue;
      }
      if (!isRecord(entry)) continue;
      if (entry.type === "session") session = String(entry.id);
      if (entry.type !== "message" || !isRecord(entry.message) || typeof entry.id !== "string" || seen.has(entry.id)) continue;
      seen.add(entry.id);
      const { role, content } = entry.message;
      const source = (typeof content === "string" ? [content] : Array.isArray(content) ? (content as unknown[]) : [])
        .flatMap((part) => (typeof part === "string" ? [part] : isRecord(part) ? [part.text, part.thinking, part.name, part.arguments && JSON.stringify(part.arguments)] : []))
        .filter((part): part is string => typeof part === "string")
        .join(" ");
      const text = source.replace(/\s+/g, " ").trim();
      const low = foldCase(text);
      const places = needles.map((needle) => low.indexOf(needle.text));
      if (places.includes(-1)) continue;
      const score = places.reduce((sum, at, i) => sum + (needles[i]!.phrase ? at * 0.1 : at + Math.max(0, 50 - needles[i]!.text.length)), 0);
      const start = Math.max(0, Math.min(...places) - 60);
      const excerpt = maskSecrets(cut(text, start, start + 180));
      hits.push({ session, at: String(entry.timestamp ?? ""), role: String(role), excerpt: `${start > 0 ? "..." : ""}${excerpt}${start + 180 < text.length ? "..." : ""}`, score });
    }
  }
  return hits.sort((a, b) => a.score - b.score || b.at.localeCompare(a.at)).slice(0, limit);
}
