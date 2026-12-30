// Notes by name, as the memory tool, the other features and the layers above use them. A note is one file in the
// repository of the project, or in the one that all projects share.
import { lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isRecord, readJsonFile, readPrivateText, writePrivateFile } from "../core/private-files.ts";
import { excerpt } from "../core/rank.ts";
import { holdsSecret } from "../core/secrets.ts";
import type { MemoryNote, MemoryService } from "../services.ts";
import { type AutoIdentity, globalId, identityOf, MemoryError, parseFile, plainFolder, projectKey, renderFile, repoPath, secretLike } from "./files.ts";
import { seeds } from "./prompts.ts";
import { WorktreeSnapshot, type Receipt } from "./provenance.ts";
import { Repo } from "./repo.ts";

const namePattern = /^[a-z0-9-]{2,64}$/;
export type Scope = "global" | "project";
type ReadNote = { readonly note: MemoryNote; readonly body: string; readonly provenance?: string };
export type Memory = Omit<Required<MemoryService>, "save" | "read"> & {
  read(name: string): ReadNote | undefined;
  save(note: Parameters<MemoryService["save"]>[0], receipt?: Receipt): MemoryNote;
  repo(scope: Scope): Repo;
  /** Creates the repository of a scope when there is none. */
  ensure(scope: Scope): Repo;
  /** Old notes that could not be taken over, with the reason. */
  leftOut: string[];
  /** What became of the memory a linked worktree had of its own, for the person. */
  moved: string[];
};

export function validName(name: unknown): asserts name is string {
  if (typeof name !== "string" || !namePattern.test(name)) throw new MemoryError("Name must contain 2 to 64 lower-case letters, digits or dashes.");
}
const words = (text: string): string[] => [...new Set(text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter(Boolean))];

export function parseNote(name: string, scope: Scope, path: string, text: string): ReadNote {
  const { header, body } = parseFile(text);
  let updatedAt = "";
  try {
    updatedAt = String(JSON.parse(header.extra.updatedAt ?? '""'));
  } catch {
    // Written by hand: it simply counts as old.
  }
  return { note: { name, description: header.description, updatedAt, scope, path }, body, ...(header.extra.provenance && { provenance: header.extra.provenance }) };
}

export function createMemory(
  configRoot: string,
  cwd: () => string,
  options: { agent?: () => string | undefined; auto?: () => AutoIdentity; trailers?: () => Record<string, string> } = {},
): Memory {
  const repos = new Map<string, Repo>();
  const imported = new Set<string>();
  const leftOut: string[] = [];
  const moved: string[] = [];
  let lastTime = 0;

  function repo(scope: Scope): Repo {
    const id = scope === "global" ? globalId : identityOf(options.agent?.(), cwd(), options.auto?.());
    let found = repos.get(id);
    if (!found) repos.set(id, (found = new Repo(configRoot, id)));
    if (!imported.has(id)) {
      imported.add(id);
      takeOver(scope, found);
      if (scope === "project") moveIn(found);
    }
    return found;
  }

  /**
   * A linked worktree had a memory of its own before it shared the one of its main checkout. Its files come over
   * where the shared memory has none or still the first one; the others stay where they were, and the person is told
   * about both.
   */
  function moveIn(target: Repo): void {
    const own = identityOf(options.agent?.(), cwd(), "path");
    if (own === target.id) return;
    const from = new Repo(configRoot, own);
    const head = from.exists() ? from.head() : undefined;
    if (!head) return;
    const marker = join(from.runtime, "moved.json");
    const saved = readJsonFile(marker);
    if (isRecord(saved) && saved.head === head && saved.to === target.id) return;
    const first = seeds();
    let taken = 0;
    let stayed: string[] = [];
    try {
      target.init(first);
      const theirs = new WorktreeSnapshot(from, head);
      // Planned under the lock of the shared memory: a session of the main checkout may have saved since.
      const plan = () => {
        const changes = new Map<string, string>();
        stayed = [];
        for (const [path, text] of theirs.files()) {
          const there = target.read(path);
          if (there === text) continue;
          // A file the shared memory still has as it was made holds nothing of the person yet.
          if ((there === undefined || there === first.get(path)) && !secretLike(path) && !secretLike(text) && theirs.allows(path, text)) changes.set(path, text);
          else stayed.push(path);
        }
        taken = changes.size;
        return changes;
      };
      target.write(plan, "chore: take over the memory of a linked worktree", { "Numaru-Writer": "worktree", "Numaru-Taken-From": own }, theirs);
    } catch (error) {
      moved.push(`The memory this worktree had until now stays in ${from.dir}; it could not be taken over yet: ${error instanceof Error ? error.message : String(error)}`);
      return;
    }
    try {
      writePrivateFile(marker, `${JSON.stringify({ head, to: target.id, at: new Date().toISOString(), stayed })}\n`);
    } catch {
      // Without the mark the next start looks again; what came over is there by then, and what stayed is named again.
    }
    const shown = stayed.slice(0, 10).join(", ") + (stayed.length > 10 ? ` and ${stayed.length - 10} more` : "");
    moved.push(
      [
        `This folder is a linked worktree; it now shares the memory of its main checkout (memory.autoIdentity "git").`,
        taken > 0 ? `${taken} ${taken === 1 ? "file" : "files"} of the memory it had until now ${taken === 1 ? "was" : "were"} taken over.` : "",
        stayed.length > 0 ? `${stayed.length} that differ from the shared memory stay only in ${from.dir}: ${shown}.` : "",
        `Set memory.autoIdentity to "path" to keep a memory for this folder alone.`,
      ]
        .filter(Boolean)
        .join(" "),
    );
  }
  function ensure(scope: Scope): Repo {
    const found = repo(scope);
    found.init(scope === "global" ? new Map() : seeds());
    return found;
  }

  /**
   * Copies the notes of versions that kept plain files. The old files stay, so going back to such a version loses
   * nothing; what it changes there later is copied again.
   */
  function takeOver(scope: Scope, target: Repo): void {
    const parts = scope === "global" ? ["memory", "global"] : ["memory", "projects", projectKey(cwd())];
    let dir: string | undefined;
    try {
      dir = plainFolder(configRoot, parts);
    } catch {
      return;
    }
    if (dir === undefined) return;
    const file = join(target.runtime, "taken-over.json");
    const saved = plainFolder(configRoot, ["memory", "agents", target.id, "runtime"]) === undefined ? undefined : readJsonFile(file);
    const known = isRecord(saved) ? saved : {};
    const changes = new Map<string, string>();
    for (const entry of readdirSync(dir).filter((item) => item.endsWith(".md") && namePattern.test(item.slice(0, -3)))) {
      const name = entry.slice(0, -3);
      try {
        const match = /^---\nname: [^\n]+\ndescription: ([^\n]+)\nupdatedAt: ([^\n]+)\n---\n([\s\S]*)$/.exec(readPrivateText(join(dir, entry), 128 * 1024));
        if (!match || known[name] === match[2]) continue;
        known[name] = match[2]!;
        const [description, updatedAt] = [JSON.parse(match[1]!) as unknown, JSON.parse(match[2]!) as unknown];
        if (typeof description !== "string" || typeof updatedAt !== "string" || !description.trim()) throw new Error("its header is damaged");
        const text = renderFile({ header: { description, extra: { updatedAt: JSON.stringify(updatedAt) } }, body: match[3]! });
        if (secretLike(text)) throw new Error("it holds something that looks like a secret");
        changes.set(`notes/${name}.md`, text);
      } catch (error) {
        leftOut.push(`${join(dir, entry)}: ${error instanceof Error ? error.message : String(error)}`);
      }
    }
    if (changes.size === 0) return;
    target.init(scope === "global" ? new Map() : seeds());
    target.write(() => changes, `chore: take over ${changes.size} saved ${changes.size === 1 ? "note" : "notes"}`);
    writePrivateFile(file, `${JSON.stringify(known)}\n`);
  }

  function load(name: string, scope: Scope): ReadNote | undefined {
    const from = repo(scope);
    if (!from.exists()) return undefined;
    const path = `notes/${name}.md`;
    const text = from.read(path);
    return text === undefined ? undefined : parseNote(name, scope, join(from.dir, path), text);
  }
  function each(scope: Scope): { note: MemoryNote; body: string }[] {
    const from = repo(scope);
    const dir = from.exists() ? plainFolder(from.dir, ["notes"]) : undefined;
    if (dir === undefined) return [];
    return readdirSync(dir)
      .filter((file) => file.endsWith(".md") && namePattern.test(file.slice(0, -3)))
      .flatMap((file) => {
        try {
          return load(file.slice(0, -3), scope) ?? [];
        } catch {
          // A malformed note must not hide the remaining notes.
          return [];
        }
      })
      .sort((a, b) => b.note.updatedAt.localeCompare(a.note.updatedAt));
  }
  function saved(): { note: MemoryNote; body: string }[] {
    const own = each("project");
    const names = new Set(own.map(({ note }) => note.name));
    return [...own, ...each("global").filter(({ note }) => !names.has(note.name))];
  }
  /** Everything else that is listed by name only: collected facts, people, reference files. */
  function others(): { note: MemoryNote; body: string }[] {
    const from = repo("project");
    const head = from.exists() ? from.head() : undefined;
    if (!head) return [];
    return [...from.tree(head).keys()]
      .filter((path) => path.endsWith(".md") && !/^(?:system|skills|reference\/self)\//.test(path) && !/^notes\/[^/]+$/.test(path))
      .flatMap((path) => {
        try {
          const { header, body } = parseFile(from.read(path) ?? "");
          const file = join(from.dir, path);
          return [{ note: { name: path.slice(0, -3), description: header.description, updatedAt: lstatSync(file).mtime.toISOString(), scope: "project" as const, path: file }, body }];
        } catch {
          return [];
        }
      });
  }

  const service: Memory = {
    repo,
    ensure,
    leftOut,
    moved,
    save(note, receipt) {
      validName(note.name);
      if (typeof note.description !== "string" || note.description.length < 1 || note.description.length > 200)
        throw new MemoryError("Description must contain 1 to 200 characters.");
      if (typeof note.body !== "string" || note.body.length > 20000) throw new MemoryError("Body must contain at most 20000 characters.");
      if (holdsSecret([note.name, note.description, note.body].join("\n")) || secretLike(note.body) || secretLike(note.description))
        throw new MemoryError("Refusing to save secret-shaped text.");
      const scope = note.scope ?? "project";
      if (scope !== "global" && scope !== "project") throw new MemoryError("Unknown memory scope.");
      const target = ensure(scope);
      lastTime = Math.max(Date.now(), lastTime + 1);
      const updatedAt = new Date(lastTime).toISOString();
      const path = `notes/${note.name}.md`;
      const text = renderFile({ header: { description: note.description, extra: { updatedAt: JSON.stringify(updatedAt) } }, body: note.body });
      target.write(() => new Map([[path, text]]), `note: ${note.name}`, { "Numaru-Writer": "memory-tool", ...options.trailers?.() }, receipt);
      return { name: note.name, description: note.description, updatedAt, scope, path: join(target.dir, path) };
    },
    read(name) {
      if (typeof name === "string" && name.includes("/")) {
        const from = repo("project");
        const path = repoPath(from.dir, name, "name");
        const text = from.exists() ? from.read(path) : undefined;
        if (text === undefined) throw new MemoryError(`${path} does not exist.`);
        const { header, body } = parseFile(text);
        const file = join(from.dir, path);
        return { note: { name: path.slice(0, -3), description: header.description, updatedAt: lstatSync(file).mtime.toISOString(), scope: "project", path: file }, body, ...(header.extra.provenance && { provenance: header.extra.provenance }) };
      }
      validName(name);
      return load(name, "project") ?? load(name, "global");
    },
    list: () => saved().map(({ note }) => note),
    documents: () => [...saved(), ...others()].map(({ note, body }) => ({ name: note.name, description: note.description, body })),
    search(query, limit = 10) {
      if (typeof query !== "string" || query.length < 1 || query.length > 1000) throw new MemoryError("Query must contain 1 to 1000 characters.");
      if (!Number.isInteger(limit) || limit < 1 || limit > 100) throw new MemoryError("Limit must be 1 to 100.");
      const terms = words(query);
      return [...saved(), ...others()]
        .map(({ note, body }) => {
          const fields = [note.name, note.description, body].map((field) => new Set(words(field)));
          const score = terms.reduce((sum, word) => sum + (fields[0]!.has(word) ? 3 : 0) + (fields[1]!.has(word) ? 2 : 0) + (fields[2]!.has(word) ? 1 : 0), 0);
          return { note, score, excerpt: excerpt(`${note.name} - ${note.description}\n${body}`, terms) };
        })
        .filter((hit) => hit.score > 0)
        .sort((a, b) => b.score - a.score || b.note.updatedAt.localeCompare(a.note.updatedAt))
        .slice(0, limit);
    },
    remove(name) {
      validName(name);
      const found = service.read(name);
      if (found === undefined) return false;
      return (
        repo(found.note.scope).write(() => new Map([[`notes/${name}.md`, null]]), `note: remove ${name}`, { "Numaru-Writer": "memory-tool", ...options.trailers?.() }) !== undefined
      );
    },
  };
  return service;
}
