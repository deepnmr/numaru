// How a background job finds its way in the memory. The engine refuses ls, find and grep for every folder as soon as
// a rule with a leading wildcard keeps files from being read, and the usual rules for private files do.
import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";

export const maxListed = 1000;
export const maxHits = 200;
const maxLine = 300;

/** Regular files at or below a place, without links and without the folder of git. */
function files(place: string): string[] {
  const info = lstatSync(place);
  if (info.isFile()) return [place];
  if (!info.isDirectory()) return [];
  return readdirSync(place)
    .filter((name) => name.toLowerCase() !== ".git")
    .sort()
    .flatMap((name) => files(join(place, name)));
}
const shown = (root: string, file: string) => {
  const path = relative(root, file).split(sep).join("/");
  return path.startsWith("../") ? file : path;
};

export function list(root: string, place: string): string {
  const found = files(place);
  if (found.length === 0) return "No files.";
  const lines = found.slice(0, maxListed).map((file) => `${shown(root, file)} (${lstatSync(file).size} bytes)`);
  return [...lines, ...(found.length > maxListed ? [`${found.length - maxListed} more files; name a folder.`] : [])].join("\n");
}

export function search(root: string, place: string, words: string): string {
  const wanted = words
    .split("|")
    .map((part) => part.trim().toLowerCase())
    .filter(Boolean);
  if (wanted.length === 0) throw new Error("Say what to look for.");
  const hits: string[] = [];
  let count = 0;
  for (const file of files(place))
    for (const [index, line] of readFileSync(file, "utf8").split("\n").entries()) {
      const low = line.toLowerCase();
      const at = Math.min(...wanted.map((part) => low.indexOf(part)).filter((position) => position >= 0));
      if (!Number.isFinite(at) || ++count > maxHits) continue;
      const from = Math.max(0, Math.min(at - maxLine / 2, line.length - maxLine));
      hits.push(`${shown(root, file)}:${index + 1}: ${line.slice(from, from + maxLine).trim()}`);
    }
  if (count === 0) return "Nothing found.";
  return [...hits, ...(count > maxHits ? [`${count - maxHits} more lines; use rarer words or name a file.`] : [])].join("\n");
}
