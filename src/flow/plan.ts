import {
  mkdirSync,
  realpathSync,
  renameSync,
  writeFileSync,
  readFileSync,
  rmSync,
  existsSync,
  lstatSync,
} from "node:fs";
import { join, relative, isAbsolute } from "node:path";
import { randomUUID } from "node:crypto";

export type Status = "draft" | "reviewed" | "rejected" | "in-progress" | "done";
export interface Plan {
  title: string;
  status: Status;
  created: string;
  goal: string;
  steps: string[];
  verification: string[];
}
const statuses: readonly string[] = [
  "draft",
  "reviewed",
  "rejected",
  "in-progress",
  "done",
];
export function slugOf(value: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(value) || value.length > 120)
    throw new Error(
      "Plan name must contain lower-case letters, digits and dashes only.",
    );
  return value;
}
export function inside(cwd: string, path: string): string {
  const resolved = realpathSync(path);
  if (lstatSync(path).isSymbolicLink())
    throw new Error("Path must not be a symbolic link.");
  const rel = relative(realpathSync(cwd), resolved);
  if (rel === ".." || rel.startsWith("../") || isAbsolute(rel))
    throw new Error("Path must stay inside the project.");
  return resolved;
}
export function projectFile(cwd: string, folder: string, name: string): string {
  if (
    !/^[a-z0-9-]+$/.test(folder) ||
    (name !== "." && !/^[a-z0-9][a-z0-9.-]*$/.test(name))
  )
    throw new Error("Invalid project file name.");
  let dir = cwd;
  for (const part of [".numaru", folder]) {
    dir = join(dir, part);
    if (!existsSync(dir)) mkdirSync(dir);
    inside(cwd, dir);
  }
  return join(dir, name);
}
export function atomicPlan(cwd: string, name: string, text: string): string {
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*(?:\.research)?\.md$/.test(name))
    throw new Error("Invalid plan file name.");
  const path = projectFile(cwd, "plans", name);
  const temporary = `${path}.${randomUUID()}.tmp`;
  try {
    writeFileSync(temporary, text, { flag: "wx", mode: 0o600 });
    renameSync(temporary, path);
  } finally {
    rmSync(temporary, { force: true });
  }
  return path;
}
export function parsePlan(
  text: string,
): { plan: Plan; missing?: never } | { missing: string[]; plan?: never } {
  const front = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/.exec(text);
  const fields: Record<string, string> = {};
  for (const line of (front?.[1] ?? "").split("\n")) {
    const match = /^(title|status|created):\s*(.+)$/.exec(line);
    if (match) fields[match[1]!] = match[2]!.trim().replace(/^"(.*)"$/, "$1");
  }
  const sections: Record<string, string> = {};
  for (const match of text.matchAll(
    /^## (Goal|Steps|Verification)\s*\r?\n([\s\S]*?)(?=^## |$(?![\s\S]))/gm,
  ))
    sections[match[1]!] = match[2]!.trim();
  const list = (value: string) =>
    value
      .split("\n")
      .map(
        (line) =>
          /^(?:\d+[.)]|[-*](?:\s+\[[ xX]\])?)\s+(.+)$/.exec(line.trim())?.[1],
      )
      .filter((line): line is string => !!line);
  const steps = list(sections.Steps ?? "");
  const verification = list(sections.Verification ?? "");
  const missing: string[] = [];
  if (!fields.title) missing.push("title");
  if (!statuses.includes(fields.status ?? "")) missing.push("status");
  if (!fields.created || Number.isNaN(Date.parse(fields.created)))
    missing.push("created");
  if (!sections.Goal) missing.push("Goal");
  if (!steps.length) missing.push("Steps");
  if (!verification.length) missing.push("Verification");
  if (missing.length) return { missing };
  return {
    plan: {
      title: fields.title!,
      status: fields.status as Status,
      created: fields.created!,
      goal: sections.Goal!,
      steps,
      verification,
    },
  };
}
export function renderPlan(plan: Plan): string {
  if (/[\r\n]/.test(plan.created)) throw new Error("Invalid creation date.");
  return `---\ntitle: ${JSON.stringify(plan.title)}\nstatus: ${plan.status}\ncreated: ${plan.created}\n---\n\n## Goal\n${plan.goal}\n\n## Steps\n${plan.steps.map((step, index) => `${index + 1}. ${step}`).join("\n")}\n\n## Verification\n${plan.verification.map((item) => `- ${item}`).join("\n")}\n`;
}
export function loadPlan(
  cwd: string,
  slug: string,
): { path: string; plan: Plan } {
  const path = join(cwd, ".numaru", "plans", `${slugOf(slug)}.md`);
  const resolved = inside(cwd, path);
  const parsed = parsePlan(readFileSync(resolved, "utf8"));
  if (parsed.missing)
    throw new Error(
      `Invalid plan; missing or empty: ${parsed.missing.join(", ")}`,
    );
  return { path, plan: parsed.plan };
}
