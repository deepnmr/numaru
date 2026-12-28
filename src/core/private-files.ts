import {
  chmodSync,
  closeSync,
  constants,
  fstatSync,
  fsyncSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { randomBytes } from "node:crypto";
import { dirname, join } from "node:path";

/** Creates the folder (and its missing parents) for the owner only, and tightens it when it already exists. */
export function ensurePrivateDir(dir: string): string {
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  const info = lstatSync(dir);
  if (info.isSymbolicLink() || !info.isDirectory())
    throw new Error(`not a plain folder: ${dir}`);
  if ((info.mode & 0o077) !== 0) chmodSync(dir, 0o700);
  return dir;
}

/** Writes a file for the owner only: to a temporary file in the same folder first, then renamed over the target. */
export function writePrivateFile(
  path: string,
  data: string | Uint8Array,
): void {
  const dir = ensurePrivateDir(dirname(path));
  try {
    if (lstatSync(path).isSymbolicLink())
      throw new Error(`refusing to write through a link: ${path}`);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  const temporary = join(dir, `.${randomBytes(8).toString("hex")}.tmp`);
  const handle = openSync(temporary, "wx", 0o600);
  try {
    writeFileSync(handle, data);
    fsyncSync(handle);
  } catch (error) {
    closeSync(handle);
    rmSync(temporary, { force: true });
    throw error;
  }
  closeSync(handle);
  try {
    renameSync(temporary, path);
  } catch (error) {
    rmSync(temporary, { force: true });
    throw error;
  }
}

/** Reads and parses a JSON file. Returns undefined when it does not exist; throws with the path when it is not valid JSON. */
export function readPrivateText(path: string, maxBytes: number): string {
  const fd = openSync(
    path,
    constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK,
  );
  try {
    const info = fstatSync(fd);
    if (!info.isFile() || info.size > maxBytes)
      throw new Error("Expected a bounded plain file");
    const text = readFileSync(fd, "utf8");
    if (Buffer.byteLength(text) > maxBytes)
      throw new Error("File exceeds size limit");
    return text;
  } finally {
    closeSync(fd);
  }
}

export function readJsonFile(path: string): unknown {
  let text: string;
  try {
    text = readPrivateText(path, 4 * 1024 * 1024);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined;
    throw error;
  }
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`${path} is not valid JSON`);
  }
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
