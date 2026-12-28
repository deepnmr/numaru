// What a team looks like: reads the many shapes a model or a file writes it in, and says clearly what is wrong.
import { existsSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { isRecord, readPrivateText } from "../core/private-files.ts";
import { TeamError, type TeamMemberSpec, type TeamSpec } from "./types.ts";

/** The session that creates the team leads it; no member may take this name. */
export const leadName = "lead";
export const maxMembers = 8;
const summaryChars = 80;

export interface Vocabulary {
  categories: readonly string[];
  agents: readonly { name: string; readOnly: boolean }[];
}

const stem = (value: string) =>
  value
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "") || "member";
const filled = (value: unknown): value is string => typeof value === "string" && value.trim() !== "";
const joined = (value: unknown) => (Array.isArray(value) ? value.filter(filled).join(", ") : "");

function promptOf(raw: Record<string, unknown>): string | undefined {
  for (const key of ["prompt", "systemPrompt", "system_prompt"]) if (filled(raw[key])) return raw[key];
  const described = [filled(raw.role) ? `Role: ${raw.role}` : "", filled(raw.description) ? raw.description : "", joined(raw.capabilities), joined(raw.responsibilities)].filter(Boolean);
  return described.length > 0 ? described.join("\n") : undefined;
}

function memberOf(raw: unknown, team: string, words: Vocabulary): Omit<TeamMemberSpec, "name"> & { name: string | undefined } {
  const label = isRecord(raw) && filled(raw.name) ? raw.name : "without a name";
  const wrong = (code: string, message: string): never => {
    throw new TeamError(code, `Team "${team}", member ${label}: ${message}`);
  };
  if (!isRecord(raw)) return wrong("INVALID_SPEC", "must be an object with a category or subagent_type, and a prompt.");
  const kinds = ["category", "subagent_type", "agent", "member", "worker", "analyst"];
  // A kind that is none of the known words is most often a category put in the wrong field.
  const category = filled(raw.category) ? raw.category.trim() : filled(raw.kind) && !kinds.includes(raw.kind) && !filled(raw.subagent_type) ? raw.kind.trim() : undefined;
  const agent = filled(raw.subagent_type) ? raw.subagent_type.trim() : undefined;
  if (category && agent) wrong("INVALID_SPEC", "names a category and a subagent_type. Choose one.");
  if (!category && !agent) wrong("INVALID_SPEC", "needs either a category or a subagent_type.");
  if (category && !words.categories.includes(category))
    wrong("UNRESOLVABLE_CATEGORY", `unknown category "${category}". Categories: ${[...words.categories].sort().join(", ")}.`);
  if (agent) {
    const known = words.agents.find((item) => item.name === agent);
    const usable = words.agents.filter((item) => !item.readOnly).map((item) => item.name).sort().join(", ");
    if (!known) wrong("UNKNOWN_SUBAGENT_TYPE", `unknown subagent_type "${agent}". Agents that can join a team: ${usable}.`);
    if (known!.readOnly) wrong("UNKNOWN_SUBAGENT_TYPE", `"${agent}" is a read-only helper and cannot join a team; ask it with the task tool. Agents that can: ${usable}.`);
  }
  const prompt = promptOf(raw);
  const summary = filled(raw.task_summary) ? raw.task_summary.replace(/\s+/g, " ").trim().slice(0, summaryChars) : undefined;
  return {
    name: filled(raw.name) ? stem(raw.name) : undefined,
    ...(category ? { category } : { agent: agent! }),
    ...(prompt ? { prompt } : category ? { prompt: "Do the part of the team's work that the lead gives you and report what you find." } : {}),
    ...(summary ? { summary } : {}),
    ...(filled(raw.worktreePath) ? { worktreePath: raw.worktreePath } : {}),
  };
}

export function readSpec(input: unknown, fallbackName: string, words: Vocabulary): TeamSpec {
  let raw = input;
  if (typeof raw === "string")
    try {
      raw = JSON.parse(raw);
    } catch (error) {
      throw new TeamError("INVALID_SPEC", `The team is a string but no JSON (${error instanceof Error ? error.message : String(error)}). Pass an object: {name, members: [{name, category or subagent_type, prompt}]}.`);
    }
  if (!isRecord(raw)) throw new TeamError("INVALID_SPEC", "The team must be an object: {name, members: [{name, category or subagent_type, prompt}]}.");
  const name = filled(raw.name) ? stem(raw.name) : stem(fallbackName);
  if (raw.lead !== undefined && raw.lead !== null)
    throw new TeamError("RESERVED_LEAD_FIELD", `Team "${name}" has a lead field. This session is the lead; list only the others under members.`);
  const given = isRecord(raw.members) ? [raw.members] : raw.members;
  if (!Array.isArray(given) || given.length === 0) throw new TeamError("INVALID_SPEC", `Team "${name}" needs at least one member.`);
  if (given.length > maxMembers) throw new TeamError("INVALID_SPEC", `Team "${name}" has ${given.length} members; ${maxMembers} is the most.`);
  const used = new Set<string>();
  const members = given.map((item): TeamMemberSpec => {
    if (isRecord(item) && filled(item.name) && stem(item.name) === leadName)
      throw new TeamError("RESERVED_LEAD_MEMBER", `Team "${name}" has a member called ${leadName}. That name belongs to this session; choose another.`);
    const member = memberOf(item, name, words);
    const base = member.name ?? stem(member.category ?? member.agent ?? "member");
    let unique = member.name ?? `${base}-1`;
    for (let i = 2; used.has(unique); i++) unique = `${base}-${i}`;
    used.add(unique);
    return { ...member, name: unique };
  });
  return { name, members };
}

/** Named teams: `.numaru/teams/<name>/config.json` of a trusted project, then the `team.teams` setting. */
export function namedSpec(name: string, project: string | undefined, configured: Record<string, unknown>): unknown {
  const found = new Set(Object.keys(configured));
  const dir = project && join(project, ".numaru", "teams");
  if (dir && existsSync(dir) && !lstatSync(dir).isSymbolicLink())
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      const file = join(dir, entry.name, "config.json");
      if (!entry.isDirectory() || !existsSync(file)) continue;
      found.add(entry.name);
      if (entry.name === name) return readPrivateText(file, 256 * 1024);
    }
  if (Object.hasOwn(configured, name)) return configured[name];
  throw new TeamError("INVALID_SPEC", `No team is called "${name}". Known teams: ${[...found].sort().join(", ") || "none"}. Pass inline_spec to put one together here.`);
}
