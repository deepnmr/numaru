// What a session sees of its memory: the files under system/ in full, everything else by name.
import { agreementsPath, agreementsSection } from "./agreements.ts";
import { expiresAt, maskSecrets, parseFile } from "./files.ts";
import { reminder } from "./prompts.ts";
import { startSubject, type Commit, type Repo } from "./repo.ts";

export interface Limits {
  /** Names shown per folder; 0 shows all. */
  maxEntriesPerDirectory: number;
  /** Size of the whole list; 0 sets no limit. */
  maxBytes: number;
}
export const sessionTrailer = "Numaru-Session";
export const writerTrailer = "Numaru-Writer";
export const softPressure = 0.8;
/** From this size of system/ on a dream is started, and below it the dream shall get. */
export const systemTarget = (warnTokens: number): number => Math.floor(softPressure * warnTokens);

const isSystem = (path: string) => path.startsWith("system/") && path.endsWith(".md");
/** A note saved by name; those are listed with their description. */
export const isNote = (path: string) => /^notes\/[^/]+\.md$/.test(path);
const isListed = (path: string) => !path.startsWith("system/") && !path.startsWith("skills/") && !isNote(path);

export interface SystemSize {
  total: number;
  files: { path: string; bytes: number; tokens: number }[];
}
/** Four bytes count as one token. */
export function systemSize(files: Iterable<[string, string]>): SystemSize {
  const list = [...files]
    .filter(([path]) => isSystem(path))
    .map(([path, text]) => ({ path, bytes: Buffer.byteLength(text), tokens: Math.ceil(Buffer.byteLength(text) / 4) }))
    .sort((a, b) => b.tokens - a.tokens || a.path.localeCompare(b.path));
  return { total: list.reduce((sum, file) => sum + file.tokens, 0), files: list };
}
export const systemFiles = (repo: Repo, rev: string): [string, string][] =>
  [...repo.texts(rev, [...repo.tree(rev).keys()].filter(isSystem))];

function names(repo: Repo, rev: string, limits: Limits): string {
  const times = repo.changedAt(rev);
  const folders = new Map<string, string[]>();
  for (const path of [...repo.tree(rev).keys()].filter(isListed)) {
    const cut = path.lastIndexOf("/") + 1;
    folders.set(path.slice(0, cut), [...(folders.get(path.slice(0, cut)) ?? []), path.slice(cut)]);
  }
  if (folders.size === 0) return "";
  const rows = [...folders]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([folder, files]) => {
      const sorted = files.sort((a, b) => (times.get(folder + b) ?? 0) - (times.get(folder + a) ?? 0) || a.localeCompare(b));
      return { folder: `$MEMORY_DIR/${maskSecrets(folder)}`, files: sorted.map(maskSecrets), shown: Math.min(sorted.length, limits.maxEntriesPerDirectory || Infinity) };
    });
  const line = ({ folder, files, shown }: (typeof rows)[number]) =>
    `${folder}: ${[...files.slice(0, shown), ...(shown < files.length ? [`(${files.length - shown} more, list the folder)`] : [])].join(", ")}`;
  const text = () => ["<external_projection>", ...rows.map(line), "</external_projection>"].join("\n");
  // The folder that shows most gives up a name first, until the list fits.
  while (limits.maxBytes > 0 && Buffer.byteLength(text()) > limits.maxBytes) {
    const widest = rows.reduce((a, b) => (b.shown > a.shown ? b : a));
    if (widest.shown === 0) break;
    widest.shown--;
  }
  return text();
}

const compiled = new WeakMap<Repo, Map<string, { text: string; tokens: number }>>();

const expiring = new WeakMap<Repo, { rev: string; found: { path: string; at: number }[] }>();
/** The files of system/ at a commit that state when they stop being true. */
export function expiries(repo: Repo, rev: string): { path: string; at: number }[] {
  const known = expiring.get(repo);
  if (known?.rev === rev) return known.found;
  const found = systemFiles(repo, rev).flatMap(([path, text]) => {
    try {
      const at = expiresAt(parseFile(text).header);
      return at === undefined ? [] : [{ path, at }];
    } catch {
      return [];
    }
  });
  expiring.set(repo, { rev, found });
  return found;
}

/**
 * The block for the prompt at one commit, and the size of system/ there. The same commit always gives the same text.
 * `asOf` leaves out the files of system/ that expired by then; a session gives the time its prompt was pinned.
 */
export function compile(repo: Repo, rev: string, limits: Limits, asOf?: number): { text: string; tokens: number } {
  const gone = asOf === undefined ? [] : expiries(repo, rev).filter(({ at }) => asOf >= at).map(({ path }) => path);
  const key = `${rev} ${limits.maxEntriesPerDirectory} ${limits.maxBytes} ${gone.join(",")}`;
  const kept = compiled.get(repo) ?? new Map<string, { text: string; tokens: number }>();
  compiled.set(repo, kept);
  const known = kept.get(key);
  if (known) return known;
  const files = systemFiles(repo, rev).filter(([path]) => !gone.includes(path)).sort(([a], [b]) => a.localeCompare(b));
  const own = ["system/persona.md", "system/identity.md"];
  const block = (path: string, text: string): string[] => {
    try {
      const { header, body } = parseFile(text);
      // What was counted stays out of the prompt; the rules are shown with their recorded breaks.
      const shown = path === agreementsPath ? agreementsSection(body) : [body];
      if (shown.length === 0) return [];
      return [`<projection>$MEMORY_DIR/${path}</projection>`, ...(own.includes(path) ? [] : [`<description>${maskSecrets(header.description)}</description>`]), maskSecrets(shown.join("\n")).trimEnd()];
    } catch {
      // A broken file is a matter for /doctor; the others still count.
      return [];
    }
  };
  const self = own.flatMap((path) => files.filter(([name]) => name === path).flatMap(([name, text]) => block(name, text)));
  const others = files
    .filter(([path]) => !own.includes(path))
    .flatMap(([path, text]) => {
      const lines = block(path, text);
      const tag = maskSecrets(path.slice(7, -3)).replace(/[^\p{L}\p{N}_-]+/gu, "-");
      return lines.length === 0 ? [] : [`<${tag}>`, ...lines, `</${tag}>`];
    });
  const list = names(repo, rev, limits);
  const parts = [
    ...(self.length ? ["<self>", ...self, "</self>"] : []),
    ...(others.length || list ? ["<memory>", ...others, ...(list ? [list] : []), "</memory>"] : []),
  ];
  const result = { text: parts.length ? [reminder.replace("your memory folder", `your memory folder, ${repo.dir}`), ...parts].join("\n") : "", tokens: systemSize(files).total };
  if (kept.size > 8) kept.clear();
  kept.set(key, result);
  return result;
}

/** What other sessions and jobs changed between two commits, as far as the prompt shows it. */
export function changesSince(repo: Repo, from: string | undefined, to: string, session: string | undefined): { added: string[]; updated: string[]; removed: string[] } {
  const touched = new Set(
    repo
      .log(from === undefined ? to : `${from}..${to}`, ["-m", "--first-parent"])
      .filter((commit) => commit.subject !== startSubject && (session === undefined || commit.trailers[sessionTrailer] !== session))
      .flatMap((commit) => commit.paths)
      .filter((path) => isSystem(path) || isListed(path) || isNote(path)),
  );
  const before = from === undefined ? new Map<string, string>() : repo.tree(from);
  const after = repo.tree(to);
  const result = { added: [] as string[], updated: [] as string[], removed: [] as string[] };
  for (const path of [...touched].sort())
    if (!before.has(path) && after.has(path)) result.added.push(path);
    else if (before.has(path) && !after.has(path)) result.removed.push(path);
    else if (after.has(path) && before.get(path) !== after.get(path) && !isListed(path)) result.updated.push(path);
  return result;
}
export function changeLine(changes: ReturnType<typeof changesSince>): string {
  let room = 20;
  const parts = (["added", "updated", "removed"] as const).flatMap((kind) => {
    const paths = changes[kind];
    if (paths.length === 0) return [];
    const shown = paths.slice(0, Math.max(0, room));
    room -= shown.length;
    return [`${kind} ${[...shown, ...(shown.length < paths.length ? [`${paths.length - shown.length} more`] : [])].join(", ")}`];
  });
  return parts.length === 0 ? "" : `- Memory changed since this session began: ${parts.join("; ")}. Your prompt still shows the earlier state; read a file if it matters now.`;
}

export const soulPaths = ["system/persona.md", "system/identity.md", "system/boundaries.md"];
export const touchesSoul = (paths: readonly string[]) => paths.some((path) => soulPaths.includes(path));
/** The newest commit in a range by which a background job changed who the agent is. */
export const soulEdit = (repo: Repo, from: string, to: string): Commit | undefined =>
  repo.log(`${from}..${to}`, ["--no-merges"]).find((commit) => touchesSoul(commit.paths) && commit.trailers[writerTrailer] !== "memory-tool");
