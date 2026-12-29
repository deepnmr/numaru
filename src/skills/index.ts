import { accessSync, constants, existsSync, readdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve } from "node:path";
import type { FeatureModule } from "../contract.ts";
import type { SkillInfo, SkillsService, UlwService } from "../services.ts";
import { trustedWorkspace } from "../shared.ts";
import { warn } from "../core/notice.ts";
import { readPrivateText } from "../core/private-files.ts";

export function parseSkill(text: string): {
  name: string;
  description: string;
  body: string;
} {
  const match = /^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)([\s\S]*)$/.exec(text);
  if (!match)
    throw new Error("SKILL.md needs front matter with name and description");
  const fields = new Map<string, string>();
  for (const line of match[1]!.split(/\r?\n/)) {
    const field = /^(name|description):\s*(.*?)\s*$/.exec(line);
    if (field) fields.set(field[1]!, field[2]!.replace(/^(["'])(.*)\1$/, "$2"));
  }
  const name = fields.get("name") ?? "";
  const description = fields.get("description") ?? "";
  if (!/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(name) || name.length > 64)
    throw new Error(
      "name must be a lowercase skill name, at most 64 characters",
    );
  if (!description.trim() || description.length > 1024)
    throw new Error(
      "description is required and must be at most 1024 characters",
    );
  return { name, description, body: match[2]!.trim() };
}

/** Skills that got another name, old to new. Every place that takes a name takes both. */
const renamed: Readonly<Record<string, string>> = { "git-master": "git" };
const otherNames = (name: string): string[] =>
  Object.entries(renamed).flatMap(([old, now]) => (old === name ? [now] : now === name ? [old] : []));

/** Whether the list names this skill under either of its names. */
const listed = (name: string, list: readonly string[]): boolean => [name, ...otherNames(name)].some((known) => list.includes(known));
/** No allow-list lets every skill through. */
export const allowed = (name: string, list: readonly string[] | undefined): boolean => list === undefined || listed(name, list);

/** The skill of this name, or the one that has its other name. */
export const named = (list: readonly SkillInfo[], name: string): SkillInfo | undefined =>
  [name, ...otherNames(name)].map((known) => list.find((skill) => skill.name === known)).find((skill) => skill !== undefined);

export function createSkills(
  bundled: string,
  user: string,
  trusted: (cwd: string) => boolean = () => false,
  disabled: () => readonly string[] = () => [],
  enabled: () => readonly string[] | undefined = () => undefined,
): SkillsService {
  function scan(cwd: string) {
    const found = new Map<string, SkillInfo>();
    const problems: { path: string; message: string }[] = [];
    function visit(folder: string, source: SkillInfo["source"]) {
      if (!existsSync(folder)) return;
      const path = join(folder, "SKILL.md");
      if (existsSync(path)) {
        try {
          const skill = parseSkill(readPrivateText(path, 256 * 1024));
          if (source === "bundled" && listed(skill.name, disabled())) return;
          if (!allowed(skill.name, enabled())) return;
          // A skill of the user under the old name still takes the place of the built-in one.
          const before = found.get(skill.name) ?? (source === "bundled" ? named([...found.values()], skill.name) : undefined);
          if (!before)
            found.set(skill.name, {
              name: skill.name,
              description: skill.description,
              path,
              source,
            });
          else
            problems.push({
              path,
              message: `Skill ${skill.name} is shadowed by ${before.source} skill`,
            });
        } catch (error) {
          problems.push({ path, message: String(error) });
        }
        return;
      }
      for (const entry of readdirSync(folder, { withFileTypes: true }).sort(
        (a, b) => a.name.localeCompare(b.name),
      )) {
        if (entry.isDirectory()) {
          const child = join(folder, entry.name);
          if (!existsSync(join(child, "SKILL.md")))
            problems.push({ path: child, message: "Missing SKILL.md" });
          visit(child, source);
        }
      }
    }
    if (trusted(cwd)) visit(join(cwd, ".numaru", "skills"), "project");
    visit(user, "user");
    visit(bundled, "bundled");
    return { list: [...found.values()], problems };
  }
  return {
    list: (cwd) => scan(cwd).list,
    problems: (cwd) => scan(cwd).problems,
    body(name, cwd) {
      const skill = named(scan(cwd).list, name);
      return skill
        ? parseSkill(readPrivateText(skill.path, 256 * 1024)).body
        : undefined;
    },
  };
}

/** Whether commits made by this skill get the footer. A skill of the user that is only called git has rules of its own. */
const commits = (skill: SkillInfo | undefined): boolean =>
  skill !== undefined && (skill.name === "git-master" || (skill.name === "git" && skill.source === "bundled"));

/** What the git skill says about the last line of a commit message. Empty when the setting is empty. */
export const footerRule = (footer: string): string =>
  footer.trim() === ""
    ? ""
    : `<numaru-commit-footer>
Every commit you create ends with this line as its own paragraph:
${footer.trim()}
Write it with a second -m: git commit -m "<message>" -m ${JSON.stringify(footer.trim())}
Author and committer stay the user's own. Add no Co-authored-by line.
</numaru-commit-footer>`;

/** Commands that need a request after them, and those that also make sense alone. */
const withRequest = ["ulw", "ultrawork", "ulw-plan", "ulw-execute", "ulw-loop", "ulw-research", "mass-ulw", "hyperplan", "refactor", "plan-work", "debugging", "large-research", "programming", "data-scientist", "browser", "ultimate-browsing", "visualize"];
const alone = ["frontend", "ast-grep", "lsp-setup", "init-deep", "remove-ai-slops", "review-work", "visual-qa", "git", "github", "dag-library", "code-review", "verify-work", "eval-integrity", "coding-agent-sessions", "give-me-tips", "onboarding"];

export const bundledVariable = "NUMARU_BUNDLED_SKILLS_DIR";
/**
 * The folder of the built-in skills: the one NUMARU_BUNDLED_SKILLS_DIR names, for working on skills, when it is a
 * readable folder given by an absolute path; else the layer's own, with `problem` saying why the variable was left out.
 */
export function bundledSkills(own: string, env: NodeJS.ProcessEnv = process.env): { dir: string; problem?: string } {
  const value = env[bundledVariable];
  if (!value) return { dir: own };
  let problem = "not an absolute path";
  if (isAbsolute(value))
    try {
      accessSync(value, constants.R_OK | constants.X_OK);
      readdirSync(value);
      return { dir: value };
    } catch (error) {
      problem = (error as NodeJS.ErrnoException).code ?? String(error);
    }
  return { dir: own, problem: `${bundledVariable}=${value} ignored (${problem}); it needs a readable folder by an absolute path. The built-in skills are used.` };
}

export const skills: FeatureModule = {
  name: "skills",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        disabled: { type: "array", maxItems: 64, items: { type: "string", minLength: 1, maxLength: 64 }, description: "Built-in skills to leave out, by name. Skills of your own are not affected" },
        enabled: { type: "array", maxItems: 256, items: { type: "string", minLength: 1, maxLength: 64 }, description: "When set, only these skills are listed, wherever they come from; disabled still leaves a built-in one out" },
        commitFooter: { type: "string", maxLength: 300, description: "Last line of commits made with the git skill. Empty adds none" },
      },
    },
    defaults: { disabled: [], commitFooter: "Made with [numaru](https://www.npmjs.com/package/numaru)" },
  },
  setup(api, shared) {
    const settings = () => shared.settings<{ disabled: string[]; enabled?: string[]; commitFooter: string }>("skills");
    const userSkills = join(shared.agentDir(), "skills");
    const { dir: builtIn, problem } = bundledSkills(join(api.layer.dir, "skills"));
    let told = false;
    if (problem)
      api.on("session_start", (_event, context) => {
        if (told) return;
        told = true;
        warn(context, problem);
      });
    const found = createSkills(
      builtIn,
      userSkills,
      (cwd) => trustedWorkspace(api, cwd),
      () => settings().disabled,
      () => settings().enabled,
    );
    const service: SkillsService = {
      ...found,
      body(name, cwd) {
        const body = found.body(name, cwd);
        return body !== undefined && commits(named(found.list(cwd), name)) ? `${body}\n\n${footerRule(settings().commitFooter)}`.trim() : body;
      },
    };
    shared.provide("skills", service);
    // A skill that is off gets no command; one of the user's under that name keeps it.
    const own = new Set(
      createSkills(builtIn, userSkills)
        .list("")
        .filter((skill) => skill.source === "user")
        .map((skill) => skill.name),
    );
    const offered = (name: string) => {
      const skill = renamed[name] ?? name;
      return allowed(skill, settings().enabled) && (!listed(skill, settings().disabled) || [skill, ...otherNames(skill)].some((known) => own.has(known)));
    };
    for (const name of [...withRequest, ...alone, ...Object.keys(renamed)].filter(offered)) {
      api.registerCommand(name, {
        description: renamed[name] ? `Old name of /${renamed[name]}.` : withRequest.includes(name) ? `Work by the ${name} skill: /${name} <request>.` : `Work by the ${name} skill; a request after it is optional.`,
        async run(args, context) {
          const body = service.body(name, context.cwd);
          if (!body) {
            context.ui.notify(`The ${name} skill is unavailable.`, "error");
            return;
          }
          if (!args.trim() && withRequest.includes(name)) {
            context.ui.notify(`Usage: /${name} <request>`, "error");
            return;
          }
          if ((name === "ulw" || name === "ultrawork") && shared.hasService("ulw"))
            shared.service<UlwService>("ulw").arm();
          const extra = shared.hasService("ulw") ? shared.service<UlwService>("ulw").companions(`/skill:${name} ${args.trim()}`) : [];
          context.session.sendUserMessage(
            // The body may name files next to it.
            [`${body}\n\nThis procedure is ${named(service.list(context.cwd), name)?.path}${args.trim() ? `\n\n## User request (JSON string)\n${JSON.stringify(args.trim())}` : "\n\nThe user asked for this procedure without further words."}`, ...extra].join("\n\n"),
          );
        },
      });
    }
    const real = (path: string) => {
      try {
        return realpathSync(path);
      } catch {
        return path;
      }
    };
    /** Other projects have folders called git as well, so that name counts only for the skill itself. */
    const opensCommits = (path: string, cwd: string): boolean => {
      const plain = path.replaceAll("\\", "/");
      if (plain.endsWith("/git-master/SKILL.md")) return true;
      if (!plain.endsWith("/git/SKILL.md")) return false;
      const skill = named(service.list(cwd), "git");
      return commits(skill) && real(skill!.path) === real(resolve(cwd, path.replace(/^~(?=\/)/, homedir())));
    };
    // The engine unfolds /skill:<name> after this hook, straight from the file: it knows neither old names nor the footer.
    api.on("input", (event, context) => {
      if (event.source === "extension") return undefined;
      const typed = /^\/skill:([a-z0-9-]+)(?= |$)/.exec(event.text)?.[1];
      if (typed && !allowed(typed, settings().enabled)) {
        context.ui.notify(`The ${typed} skill is not in skills.enabled.`, "error");
        return { action: "handled" as const };
      }
      if (!typed || (typed !== "git" && !renamed[typed])) return undefined;
      const skill = named(service.list(context.cwd), typed);
      if (!skill) return undefined;
      const text = `/skill:${skill.name}${event.text.slice(`/skill:${typed}`.length)}`;
      const rule = commits(skill) ? footerRule(settings().commitFooter) : "";
      // A queued message is answered in a turn of its own, so the rule travels inside it.
      if (rule && event.streamingBehavior !== undefined) return { action: "transform" as const, text: `${text}\n\n${rule}` };
      if (rule) context.session.sendMessage({ type: "skills", text: rule, display: false });
      return text === event.text ? undefined : { action: "transform" as const, text };
    });
    // The model usually opens a skill with the read tool, past the service.
    api.on("tool_result", (event, context) => {
      if (event.toolName !== "read" || event.isError) return undefined;
      const input = event.input;
      const path = typeof input === "object" && input !== null && "path" in input ? String(input.path) : "";
      const rule = footerRule(settings().commitFooter);
      if (rule === "" || !opensCommits(path, context.cwd)) return undefined;
      return { content: [...event.content, { type: "text" as const, text: rule }] };
    });
    // Default engine discovery accepts a missing name by using the folder name.
    // Remove those invalid entries from the advertised catalog without loading bodies.
    api.on("before_agent_start", (event, context) => {
      const invalid = new Set(
        service.problems(context.cwd).map((problem) => problem.path),
      );
      const trusted = trustedWorkspace(api, context.cwd);
      const enabled = settings().enabled;
      if (!invalid.size && trusted && enabled === undefined) return;
      const systemPrompt = event.systemPrompt.replace(
        / {2}<skill>\n[\s\S]*? {2}<\/skill>\n/g,
        (block) => {
          const location = /<location>(.*?)<\/location>/
            .exec(block)?.[1]
            ?.replaceAll("&lt;", "<")
            .replaceAll("&gt;", ">")
            .replaceAll("&quot;", '"')
            .replaceAll("&apos;", "'")
            .replaceAll("&amp;", "&");
          if (!location) return block;
          const name = /<name>(.*?)<\/name>/.exec(block)?.[1];
          if (name !== undefined && !allowed(name, enabled)) return "";
          const projectPath = relative(
            join(context.cwd, ".numaru", "skills"),
            location,
          );
          const project =
            projectPath === "" ||
            (!projectPath.startsWith("..") && !isAbsolute(projectPath));
          return invalid.has(location) || (!trusted && project) ? "" : block;
        },
      );
      return systemPrompt === event.systemPrompt ? undefined : { systemPrompt };
    });
    // The engine already scans project and user folders, project first, and keeps the first name.
    api.on("resources_discover", (event) => ({
      skillPaths: service
        .list(event.cwd)
        .filter((skill) => skill.source === "bundled")
        .map((skill) => skill.path),
    }));
  },
};
