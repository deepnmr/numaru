// Text added to the instructions of one agent, from the setting delegate.agentInstructions: the text itself, or
// file://<path> to read it from a file in the project or in the agents folder of numaru.
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

export const appendMaxBytes = 256 * 1024;

const within = (root: string, path: string) => {
  const rest = relative(root, path);
  return rest === "" || (rest !== ".." && !rest.startsWith(`..${sep}`) && !isAbsolute(rest));
};
const real = (path: string) => {
  try {
    return realpathSync(path);
  } catch {
    return undefined;
  }
};

export function agentAppend(value: string, project: string, agentDir: string): { text: string } | { problem: string } {
  if (!value.startsWith("file://")) return { text: value };
  let path: string;
  try {
    const given = decodeURIComponent(value.slice(7));
    path = resolve(project, given.startsWith("~/") ? join(homedir(), given.slice(2)) : given);
  } catch {
    return { problem: "the file URI is malformed" };
  }
  const roots = [project, join(agentDir, "agents")];
  const rejected = { problem: `${path} lies outside the project and ${roots[1]}` };
  if (!roots.some((root) => within(resolve(root), path))) return rejected;
  const target = real(path);
  if (target === undefined) return { problem: `${path} does not exist` };
  // A link inside the project may point anywhere.
  if (!roots.some((root) => real(root) !== undefined && within(real(root)!, target))) return rejected;
  try {
    const info = lstatSync(target);
    if (!info.isFile()) return { problem: `${path} is not a file` };
    if (info.size > appendMaxBytes) return { problem: `${path} is larger than ${appendMaxBytes} bytes` };
    return { text: readFileSync(target, "utf8").trim() };
  } catch {
    return { problem: `${path} could not be read` };
  }
}
