// What a background job left in its worktree, on its way into the memory: committed for it, checked file by file, and
// rewritten without the files that break a rule. One bad file must not cost the good ones.
import { existsSync, lstatSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isRecord } from "../core/private-files.ts";
import { agreementsPath, agreementsViolation } from "./agreements.ts";
import { provenanceLine } from "./receipt-key.ts";
import { headerPattern, headerProblem, maskSecrets, repairDescription, secretLike, underContract } from "./files.ts";
import { Kept, readOnly } from "./kept.ts";
import { git, type GitOptions, type Repo } from "./repo.ts";

export type Kind = "reflection" | "dream";
export interface LeftOut {
  path: string;
  reason: string;
}
export type Screened = { tip: string; paths: string[]; leftOut: LeftOut[] } | { refused: string };

const maxMessage = 16 * 1024;
const maxRounds = 3;
const minLostLines = 50;
const factsFolder = "notes/facts/";
/** Trailers that only this program may write. */
const ownTrailer = /^numaru-[a-z-]+:/i;
/** A job that takes the name of the message file for a path in its worktree writes it to one of these. */
const misplaced = ["commit-message.txt", "COMMIT_MESSAGE_PATH", "$COMMIT_MESSAGE_PATH"];

/** The names come from the job, so none of them may act as a pattern. */
const literal = (dir: string, args: readonly string[], options?: GitOptions) => git(dir, ["--literal-pathspecs", ...args], options);

/** Commits the edits of a job, which has no git of its own. An emptied file is never meant as a deletion. */
export function commitEdits(worktree: string, kind: Kind, messageFile: string): void {
  const fields = literal(worktree, ["status", "--porcelain", "-z", "--untracked-files=all"]).stdout.split("\0");
  const edits: { path: string; fresh: boolean }[] = [];
  for (let i = 0; i < fields.length; i++) {
    const field = fields[i]!;
    if (field.length < 4) continue;
    edits.push({ path: field.slice(3), fresh: field.startsWith("??") });
    // A move carries its source as the next field.
    if (/^[RC]/.test(field)) i++;
  }
  if (edits.length === 0) return;
  let message = existsSync(messageFile) && lstatSync(messageFile).isFile() ? readFileSync(messageFile, "utf8") : "";
  for (const { path, fresh } of edits) {
    const file = join(worktree, path);
    const info = lstatSync(file, { throwIfNoEntry: false });
    if (!info?.isFile()) continue;
    if (fresh && misplaced.includes(path)) {
      message ||= readFileSync(file, "utf8");
      rmSync(file);
    } else if (info.size === 0) {
      if (fresh) rmSync(file);
      else literal(worktree, ["checkout", "--quiet", "HEAD", "--", path]);
    } else if (underContract(path)) {
      const text = readFileSync(file, "utf8");
      const repaired = repairDescription(text);
      if (repaired !== text) writeFileSync(file, repaired);
    }
  }
  literal(worktree, ["add", "-A", "--", "."]);
  if (literal(worktree, ["diff", "--cached", "--quiet"], { accept: "any" }).code === 0) return;
  const said = maskSecrets(message.slice(0, maxMessage).replace(/\r\n?/g, "\n"))
    .split("\n")
    .filter((line) => !ownTrailer.test(line.trim()))
    .join("\n")
    .trim();
  const wanted = said && !secretLike(said) ? said : `chore(${kind}): update memory`;
  literal(worktree, ["commit", "--quiet", "--no-verify", "-F", "-"], { input: `${wanted}\n\nNumaru-Writer: ${kind}\n` });
}

interface Change {
  path: string;
  before: boolean;
  after: boolean;
  link: boolean;
}
const isLink = (mode: string) => mode === "120000" || mode === "160000";
function changes(raw: string): Change[] {
  const fields = raw.split("\0");
  const found: Change[] = [];
  for (let i = 0; i + 1 < fields.length; i += 2) {
    const [before = "", after = ""] = fields[i]!.slice(1).split(" ");
    found.push({ path: fields[i + 1]!, before: before !== "000000", after: after !== "000000", link: isLink(after) });
  }
  return found;
}

const lines = (text: string | undefined) => new Set((text ?? "").split(/\r?\n/).filter((line) => line.trim()));
/**
 * Notes that were cut to less than half and lost most of their lines: a model that wants to add one line may write the
 * whole file with only that line. A line that another changed note holds now was moved, not lost.
 */
function shrunk(changed: readonly Change[], before: ReadonlyMap<string, string>, after: ReadonlyMap<string, string>): Map<string, string> {
  const notes = changed
    .filter((change) => change.after && change.path.endsWith(".md"))
    .map(({ path }) => ({ path, old: lines(before.get(path)), now: lines(after.get(path)) }));
  const found = new Map<string, string>();
  for (let known = -1; known !== found.size; ) {
    known = found.size;
    // A note that goes back to its old text keeps no lines for the others.
    const staying = notes.filter(({ path }) => !found.has(path));
    const kept = new Set(staying.flatMap(({ now }) => [...now]));
    for (const { path, old, now } of staying) {
      if (now.size >= old.size / 2) continue;
      const lost = [...old].filter((line) => !kept.has(line)).length;
      if (lost >= minLostLines && lost > old.size / 2) found.set(path, `the change would lose ${lost} of ${old.size} lines; edit the note instead of rewriting it`);
    }
  }
  return found;
}

/** What one check reads of commits. A commit never changes, so git is asked for each thing once. */
class Reads {
  private repo: Repo;
  private answers = new Map<string, string>();
  private blobs = new Map<string, string>();
  constructor(repo: Repo) {
    this.repo = repo;
  }
  /** The arguments have to name commits by their ids, not by a branch. */
  run(...args: string[]): string {
    const key = args.join("\0");
    const known = this.answers.get(key);
    if (known !== undefined) return known;
    const { stdout } = this.repo.run(args);
    this.answers.set(key, stdout);
    return stdout;
  }
  paths(rev: string): string[] {
    return [...this.repo.tree(rev).keys()];
  }
  texts(rev: string, paths: readonly string[]): Map<string, string> {
    const tree = this.repo.tree(rev);
    const wanted = paths.flatMap((path) => (tree.has(path) ? [[path, tree.get(path)!] as const] : []));
    const unread = new Map(wanted.filter(([, id]) => !this.blobs.has(id)).map(([path, id]) => [id, path]));
    for (const [path, text] of this.repo.texts(rev, [...unread.values()])) this.blobs.set(tree.get(path)!, text);
    return new Map(wanted.flatMap(([path, id]) => (this.blobs.has(id) ? [[path, this.blobs.get(id)!] as const] : [])));
  }
}

/** New and old place of each file that was moved, as git sees it. */
function moves(reads: Reads, base: string, tip: string): Map<string, string> {
  const fields = reads.run("diff", "--name-status", "-M", "-z", base, tip, "--").split("\0");
  const found = new Map<string, string>();
  for (let i = 0; i + 1 < fields.length; i += /^[RC]/.test(fields[i]!) ? 3 : 2) if (fields[i]!.startsWith("R")) found.set(fields[i + 2]!, fields[i + 1]!);
  return found;
}
/** Adds to the files that go back those that have to go with them, and for a dream what the notes would lose. */
function settle(reads: Reads, base: string, tip: string, kind: Kind, bad: ReadonlyMap<string, string>): Map<string, string> {
  const side = (rev: string) => {
    const files = reads.paths(rev);
    return { files, notes: reads.texts(rev, files.filter((path) => path.endsWith(".md"))) };
  };
  const kept = new Kept(side(base), side(tip), moves(reads, base, tip));
  for (const [path, reason] of bad) kept.putBack(path, reason);
  if (kind === "dream") kept.settle();
  else kept.links();
  return kept.back;
}

/** Why each changed file of the tip may not stay, judged by what the memory held before. */
function problems(reads: Reads, base: string, tip: string, kind: Kind, changed: readonly Change[]): Map<string, string> {
  const paths = changed.map(({ path }) => path);
  const [before, after] = [reads.texts(base, paths), reads.texts(tip, paths)];
  const found = new Map<string, string>();
  for (const change of changed) {
    const { path } = change;
    const [old, now] = [before.get(path), after.get(path)];
    const header = old === undefined ? undefined : headerPattern.exec(old.replace(/\r\n?/g, "\n"))?.[1];
    const broken = path === agreementsPath ? agreementsViolation(old, now) : undefined;
    if (kind !== "dream" && path.startsWith(factsFolder)) found.set(path, `only the extraction of facts and dreams change ${factsFolder}`);
    else if (broken) found.set(path, broken);
    else if (path.endsWith(".md") && old !== undefined && readOnly(old)) found.set(path, "the note is marked read_only");
    else if (path.endsWith(".md") && change.after && old && now === "") found.set(path, "the note would be empty; a note is deleted, not emptied");
    else if (underContract(path) && now !== undefined) {
      const problem = headerProblem(now);
      // An old flaw the job did not touch is not its fault.
      if (problem && (header === undefined || headerPattern.exec(now.replace(/\r\n?/g, "\n"))?.[1] !== header)) found.set(path, `invalid front matter: ${problem}`);
    }
  }
  return found;
}

const leftOutTrailer = "Numaru-Left-Out";
/** What the trailers of a commit say was left out. Only whole entries count; the paths are masked like every stored text. */
function reported(trailers: readonly string[]): LeftOut[] {
  return trailers.flatMap((line) => {
    try {
      const said: unknown = JSON.parse(line);
      return isRecord(said) && typeof said.path === "string" && typeof said.reason === "string" ? [{ path: said.path, reason: said.reason }] : [];
    } catch {
      return [];
    }
  });
}

/**
 * One commit on the base with everything but these files, and with the report of what was left out, also when nothing
 * else remains. A file that was moved goes back to where it was. The commit is finished in an index of its own before
 * the branch moves to it, and the folder follows last: whoever takes up a job that was cut off here finds the branch
 * as the job left it or the whole commit, never files put back without a word.
 */
function rewrite(reads: Reads, worktree: string, base: string, tip: string, without: ReadonlySet<string>, leftOut: readonly LeftOut[], kind: Kind): string {
  const back = new Set(without);
  for (const [to, from] of moves(reads, base, tip)) if (without.has(to)) back.add(from);
  const before = new Map(
    reads
      .run("ls-tree", "-r", "-z", base)
      .split("\0")
      .map((entry) => [entry.slice(entry.indexOf("\t") + 1), entry]),
  );
  const entries = [...back].map((path) => before.get(path) ?? `0 ${"0".repeat(base.length)}\t${path}`);
  const subject = maskSecrets(reads.run("log", "-1", "--format=%s", tip).trim());
  // Lies beside the folder of the job, where whatever a stopped job leaves is swept away.
  const index = `${worktree}.index`;
  const clear = () => [index, `${index}.lock`].forEach((file) => rmSync(file, { force: true }));
  clear();
  let tree: string;
  try {
    git(worktree, ["read-tree", tip], { index });
    if (entries.length > 0) git(worktree, ["update-index", "-z", "--replace", "--index-info"], { index, input: `${entries.join("\0")}\0` });
    tree = git(worktree, ["write-tree"], { index }).stdout.trim();
  } finally {
    clear();
  }
  const notes = leftOut.map((item) => `${leftOutTrailer}: ${JSON.stringify({ path: maskSecrets(item.path), reason: maskSecrets(item.reason) })}`);
  const message = [subject || `chore(${kind}): update memory`, "", `Numaru-Writer: ${kind}`, ...notes, ""].join("\n");
  const made = git(worktree, ["commit-tree", tree, "-p", base, "-F", "-"], { input: message }).stdout.trim();
  git(worktree, ["update-ref", "HEAD", made]);
  git(worktree, ["reset", "--quiet", "--hard", made]);
  return made;
}

/** Takes the files that break a rule out of the branch until the rest is sound. */
export function screen(repo: Repo, worktree: string, base: string, start: string, kind: Kind): Screened {
  // By masked path, since that is all a report keeps.
  const leftOut = new Map<string, string>();
  const reads = new Reads(repo);
  const list = () => [...leftOut].map(([path, reason]) => ({ path, reason }));
  let tip = start;
  for (let round = 0; ; round++) {
    const changed = changes(reads.run("diff", "--raw", "--no-renames", "--no-abbrev", "-z", base, tip, "--"));
    // The merge keeps the whole history of the branch, so every version on the way counts.
    const commits: string[] = [];
    for (const entry of reads.run("log", "--reverse", `--format=%x01%H%n%(trailers:key=${leftOutTrailer},valueonly)`, `${base}..${tip}`).split("\u0001").slice(1)) {
      const [sha = "", ...trailers] = entry.split("\n");
      commits.push(sha);
      // An earlier check of this branch may have been cut off after it left something out.
      for (const { path, reason } of reported(trailers)) if (!leftOut.has(path)) leftOut.set(path, reason);
    }
    if (changed.length === 0) return { tip, paths: [], leftOut: list() };
    const secrets = new Map<string, string>();
    for (const sha of commits) {
      const written = changes(reads.run("diff-tree", "-r", "-m", "--no-commit-id", "--no-renames", "--diff-filter=AMT", "--raw", "-z", sha));
      const link = written.find((change) => change.link);
      if (link) return { refused: `${maskSecrets(link.path)} is a link.` };
      const texts = reads.texts(sha, written.map(({ path }) => path));
      for (const { path } of written) {
        const text = texts.get(path) ?? "";
        if (secretLike(path) || secretLike(text)) secrets.set(path, "it holds something that looks like a secret");
        else if (provenanceLine(text) !== undefined) secrets.set(path, "remove the reserved provenance header");
      }
    }
    let bad = problems(reads, base, tip, kind, changed);
    // The folder of a check that was cut off still held what had been left out, and it was committed once more.
    for (const { path } of changed) {
      const reason = leftOut.get(maskSecrets(path));
      if (reason !== undefined && !bad.has(path)) bad.set(path, reason);
    }
    // A secret of an earlier commit may be gone from the tip: made one commit first, only what is still there counts.
    if (commits.length === 1) for (const [path, reason] of secrets) bad.set(path, reason);
    if (kind !== "dream" && bad.size === 0 && secrets.size === 0) {
      const paths = changed.map(({ path }) => path);
      bad = shrunk(changed, reads.texts(base, paths), reads.texts(tip, paths));
    }
    if (kind === "dream" || changed.some(({ after }) => !after)) bad = settle(reads, base, tip, kind, bad);
    if (bad.size === 0 && secrets.size === 0) return { tip, paths: changed.map(({ path }) => path), leftOut: list() };
    if (round >= maxRounds) {
      const [[path, reason]] = [...secrets, ...bad] as [[string, string]];
      return { refused: `${maskSecrets(path)}: ${reason}` };
    }
    for (const [path, reason] of bad) if (!leftOut.has(maskSecrets(path))) leftOut.set(maskSecrets(path), reason);
    tip = rewrite(reads, worktree, base, tip, new Set(bad.keys()), list(), kind);
  }
}

export const describeLeftOut = (leftOut: readonly LeftOut[]): string =>
  `Left out ${leftOut.length} ${leftOut.length === 1 ? "change" : "changes"}: ${leftOut.map(({ path, reason }) => `${maskSecrets(path)} (${maskSecrets(reason)})`).join("; ")}`;
