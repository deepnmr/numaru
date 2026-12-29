import { existsSync, readdirSync } from "node:fs";
import { isAbsolute, join, relative } from "node:path";
import type { FeatureModule } from "../contract.ts";
import type { SkillInfo, SkillsService, UlwService } from "../services.ts";
import { trustedWorkspace } from "../shared.ts";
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

export function createSkills(
  bundled: string,
  user: string,
  trusted: (cwd: string) => boolean = () => false,
  disabled: () => readonly string[] = () => [],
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
          if (source === "bundled" && disabled().includes(skill.name)) return;
          if (!found.has(skill.name))
            found.set(skill.name, {
              name: skill.name,
              description: skill.description,
              path,
              source,
            });
          else
            problems.push({
              path,
              message: `Skill ${skill.name} is shadowed by ${found.get(skill.name)!.source} skill`,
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
      const skill = scan(cwd).list.find((entry) => entry.name === name);
      return skill
        ? parseSkill(readPrivateText(skill.path, 256 * 1024)).body
        : undefined;
    },
  };
}

const commitSkill = "git-master";

/** What the git-master skill says about the last line of a commit message. Empty when the setting is empty. */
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
const alone = ["frontend", "ast-grep", "lsp-setup", "init-deep", "remove-ai-slops", "review-work", "visual-qa", "git-master", "dag-library", "code-review", "verify-work", "coding-agent-sessions", "give-me-tips", "onboarding"];

export const skills: FeatureModule = {
  name: "skills",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        disabled: { type: "array", maxItems: 64, items: { type: "string", minLength: 1, maxLength: 64 }, description: "Built-in skills to leave out, by name. Skills of your own are not affected" },
        commitFooter: { type: "string", maxLength: 300, description: "Last line of commits made with the git-master skill. Empty adds none" },
      },
    },
    defaults: { disabled: [], commitFooter: "Made with [numaru](https://www.npmjs.com/package/numaru)" },
  },
  setup(api, shared) {
    const settings = () => shared.settings<{ disabled: string[]; commitFooter: string }>("skills");
    const found = createSkills(
      join(api.layer.dir, "skills"),
      join(shared.agentDir(), "skills"),
      (cwd) => trustedWorkspace(api, cwd),
      () => settings().disabled,
    );
    const service: SkillsService = {
      ...found,
      body(name, cwd) {
        const body = found.body(name, cwd);
        return body !== undefined && name === commitSkill ? `${body}\n\n${footerRule(settings().commitFooter)}`.trim() : body;
      },
    };
    shared.provide("skills", service);
    for (const name of [...withRequest, ...alone]) {
      api.registerCommand(name, {
        description: withRequest.includes(name) ? `Work by the ${name} skill: /${name} <request>.` : `Work by the ${name} skill; a request after it is optional.`,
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
            [`${body}\n\nThis procedure is ${service.list(context.cwd).find((skill) => skill.name === name)?.path}${args.trim() ? `\n\n## User request (JSON string)\n${JSON.stringify(args.trim())}` : "\n\nThe user asked for this procedure without further words."}`, ...extra].join("\n\n"),
          );
        },
      });
    }
    // The model usually opens a skill with the read tool, past the service.
    api.on("tool_result", (event) => {
      if (event.toolName !== "read" || event.isError) return undefined;
      const input = event.input;
      const path = typeof input === "object" && input !== null && "path" in input ? String(input.path) : "";
      const rule = footerRule(settings().commitFooter);
      if (rule === "" || !path.replaceAll("\\", "/").endsWith(`/${commitSkill}/SKILL.md`)) return undefined;
      return { content: [...event.content, { type: "text" as const, text: rule }] };
    });
    // Default engine discovery accepts a missing name by using the folder name.
    // Remove those invalid entries from the advertised catalog without loading bodies.
    api.on("before_agent_start", (event, context) => {
      const invalid = new Set(
        service.problems(context.cwd).map((problem) => problem.path),
      );
      const trusted = trustedWorkspace(api, context.cwd);
      if (!invalid.size && trusted) return;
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
