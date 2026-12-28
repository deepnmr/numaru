import type { FeatureModule, HookEvents } from "../contract.ts";
import { changeOf } from "../core/changed.ts";
import { findComments, syntaxOf, type Comment } from "./scan.ts";

const mostListed = 50;
const longest = 300;

const steps = ["given", "when", "then", "arrange", "act", "assert", "when & then", "when&then"];
/** Beginnings of comments that programs read. */
const directives = [
  "type:", "noqa", "pyright:", "ruff:", "mypy:", "pylint:", "flake8:", "pyre:", "pytype:", "eslint-", "prettier-ignore", "ts-ignore", "ts-expect-error", "clippy:",
  "allow", "deny", "warn", "forbid", "ts-nocheck", "ts-check", "type {", "biome-ignore", "oxlint-", "deno-lint", "istanbul ", "c8 ", "v8 ignore", "webpack", "vite-ignore",
  "__pure__", "jsx", "go:", "+build", "nolint", "nosec", "shellcheck", "rubocop:", "frozen_string_literal", "-*-", "coding:", "syntax=", "yaml-language-server", "sourcemappingurl",
  "<reference", "/ <reference", "region", "endregion", "spdx-", "license",
];
/** A note about the change itself, which belongs into the commit message. */
const memo = new RegExp(
  `^(?:(?:changed?|converted?|modif(?:y|ied)|moved?|migrated?|renamed?|switch(?:ed)?|updated?) (?:from|to)\\b|(?:add(?:ed)?|deleted?|removed?|replaced?|implement(?:ed)?|refactor(?:ed|ing)?|previously|before this|after this|here we|was changed)\\b|implementation (?:of|note)\\b|now (?:we|this|it)\\b|note:|this (?:implement|add|remove|change|fixe?)s?\\b|[a-z]+ *-> *[a-z])`,
  "i",
);
const bare = (text: string) => text.replace(/^(?:\/\/+|\/\*+|#+|--+|<!--|\(\*|\{-)\s*/, "").replace(/^\*+\s*/, "").trim();

export function wanted({ text }: Comment): boolean {
  if (text.startsWith("#!")) return false;
  const words = bare(text).toLowerCase();
  // A line of nothing but marks says nothing that could be judged.
  if (!/[\p{L}\p{N}]/u.test(words)) return false;
  const plain = words.replace(/\s*(?:\*\/|-->|\*\)|-\})$/, "").replace(/^[@#]/, "");
  return !steps.includes(plain) && !directives.some((start) => plain.startsWith(start));
}
export const isMemo = ({ text }: Comment): boolean => memo.test(bare(text));

/** Comments that a change brought in: those of the new text that the text it replaced did not have. */
export function newComments(path: string, pieces: readonly { before: string; after: string }[]): Comment[] {
  const syntax = syntaxOf(path);
  if (!syntax) return [];
  const key = ({ text }: Comment) => text.trim().toLowerCase();
  return pieces.flatMap(({ before, after }) => {
    const old = new Set(before === "" ? [] : findComments(before, syntax).map(key));
    return findComments(after, syntax).filter((comment) => !old.has(key(comment)) && wanted(comment));
  });
}

const clip = (text: string) => (text.length > longest ? `${text.slice(0, longest)}…` : text);

export function advice(path: string, comments: readonly Comment[], whole: boolean, prompt = ""): string {
  const listed = [
    ...comments.slice(0, mostListed).map((comment) => `- ${whole ? `line ${comment.line}: ` : ""}${isMemo(comment) ? "[about the change] " : ""}${clip(comment.text)}`),
    ...(comments.length > mostListed ? [`- and ${comments.length - mostListed} more`] : []),
  ].join("\n");
  if (prompt !== "") return prompt.replaceAll("{{comments}}", () => listed);
  return [
    `numaru comment check: ${path} has new comments or docstrings.`,
    "Look at each one and take the first case that fits:",
    "1. It was there before this change: leave it.",
    "2. It marks a step of a test (given, when, then): leave it.",
    "3. A reader needs it, because the code cannot say it: a hard algorithm, a security or speed reason, a formula, a regular expression, the documentation of a public interface. Keep it and tell the user in one sentence why.",
    "4. Anything else: remove it, and let names and structure say it instead.",
    ...(comments.some(isMemo) ? ["Lines marked [about the change] tell what was edited. Remove them; the commit message is the place for that."] : []),
    "Do this now, before other work, and hold later edits to the same measure.",
    listed,
  ].join("\n");
}

export const comments: FeatureModule = {
  name: "comments",
  settings: {
    schema: {
      type: "object",
      additionalProperties: false,
      properties: {
        prompt: { type: "string", maxLength: 8000, description: "Own text instead of the built-in advice; {{comments}} stands for the comments that were found" },
      },
    },
    defaults: { prompt: "" },
  },
  setup(api, shared) {
    const told = new Set<string>();
    api.on("turn_start", () => told.clear());
    api.on("tool_result", (event: HookEvents["tool_result"], context) => {
      const change = changeOf(event, context.cwd);
      if (!change || told.has(change.file)) return undefined;
      const found = newComments(change.file, change.pieces);
      if (found.length === 0) return undefined;
      told.add(change.file);
      const { prompt } = shared.settings<{ prompt: string }>("comments");
      return { content: [...event.content, { type: "text", text: advice(change.shown, found, event.toolName === "write", prompt) }] };
    });
  },
};
