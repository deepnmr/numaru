// Which checkout a folder belongs to. All linked worktrees of one repository share the memory of its main checkout,
// so a helper that works in a worktree of its own remembers what the session remembers.
import { readFileSync, realpathSync, statSync } from "node:fs";
import { basename, dirname, join, relative, resolve } from "node:path";

const firstLine = (file: string): string | undefined => {
  try {
    return readFileSync(file, "utf8").split(/\r?\n/, 1)[0]!.trim() || undefined;
  } catch {
    return undefined;
  }
};
export const real = (path: string): string | undefined => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

/** The keys `bare` and `worktree` of the section core, as git writes them; includes are not followed. */
function coreOf(config: string): { bare?: boolean; worktree?: string } {
  const found: { bare?: boolean; worktree?: string } = {};
  let core = false;
  for (const raw of config.split(/\r?\n/)) {
    const line = raw.trim();
    const section = /^\[\s*([A-Za-z0-9.-]+)(?:\s+"[^"]*")?\s*\]/.exec(line);
    if (section) {
      core = section[1]!.toLowerCase() === "core";
      continue;
    }
    const entry = core ? /^(bare|worktree)\s*=\s*(.*)$/i.exec(line) : null;
    if (!entry) continue;
    let value = entry[2]!.replace(/\s+[#;].*$/, "").trim();
    if (value.length >= 2 && value.startsWith('"') && value.endsWith('"')) value = value.slice(1, -1);
    if (entry[1]!.toLowerCase() === "bare") found.bare = /^(?:true|yes|on|1)$/i.test(value);
    else found.worktree = value;
  }
  return found;
}

/** The working folder of a repository's main checkout, from its git folder; undefined when git does not say. */
function mainOf(repository: string): string | undefined {
  if (basename(repository) === ".git") return dirname(repository);
  let config: string;
  try {
    config = readFileSync(join(repository, "config"), "utf8");
  } catch {
    return undefined;
  }
  const core = coreOf(config);
  return core.worktree ? resolve(repository, core.worktree) : core.bare === true ? repository : undefined;
}

/**
 * For a folder in a linked worktree, the same folder in the main checkout of its repository; undefined for every
 * other folder. It reads the files git keeps and starts no git: the `.git` file of the worktree names its admin
 * folder, whose `gitdir` must name that file again and whose `commondir` names the repository. Whatever is missing,
 * unreadable or does not point back means no linked worktree.
 */
export function mainCheckout(cwd: string): string | undefined {
  const start = resolve(cwd);
  for (let dir = start; ; dir = dirname(dir)) {
    const marker = join(dir, ".git");
    let file: boolean;
    try {
      file = statSync(marker).isFile();
    } catch {
      if (dirname(dir) === dir) return undefined;
      continue;
    }
    if (!file) return undefined;
    const target = /^gitdir:\s*(.+)$/.exec(firstLine(marker) ?? "")?.[1]?.trim();
    if (!target) return undefined;
    const admin = resolve(dir, target);
    const common = firstLine(join(admin, "commondir"));
    const back = firstLine(join(admin, "gitdir"));
    // A pointer that was copied, or that names the admin folder of another clone, is not taken.
    const claimed = back && real(resolve(admin, back));
    if (!common || !claimed || claimed !== real(marker)) return undefined;
    const root = mainOf(resolve(admin, common));
    const main = root && real(root);
    if (!main) return undefined;
    const inside = relative(dir, start);
    return inside ? (real(join(main, inside)) ?? join(main, inside)) : main;
  }
}
