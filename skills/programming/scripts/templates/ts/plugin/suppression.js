// After pingdotgg/t3code (MIT, see LICENSE). A lint directive says why after "--" or in a comment on the line above; a
// directive of the type checker says why behind it or above it. Enabling again needs no reason.
const DIRECTIVE =
  /^\s*\*?\s*(?:(?:oxlint|eslint)-(?:disable|enable)|@ts-(?:expect-error|ignore|nocheck)|@effect-diagnostics)/u;
const TYPE_DIRECTIVE = /^\s*\*?\s*@ts-(?:expect-error|ignore|nocheck)(?![\w-])(.*)$/su;
const BLANK = /^[\s*]*$/u;

export default {
  meta: {
    type: "suggestion",
    docs: { description: "Every lint or type checker suppression says why." },
  },
  create(context) {
    const { sourceCode } = context;
    return {
      Program() {
        const comments = sourceCode.getAllComments();
        // Comments that stand alone on their lines, by the line they end on.
        const alone = new Map();
        for (const comment of comments) {
          const { line, column } = comment.loc.start;
          if ((sourceCode.lines[line - 1] ?? "").slice(0, column).trim() === "")
            alone.set(comment.loc.end.line, comment);
        }
        const reasonAbove = (comment) => {
          let above = alone.get(comment.loc.start.line - 1);
          while (above && (DIRECTIVE.test(above.value) || BLANK.test(above.value)))
            above = alone.get(above.loc.start.line - 1);
          return above !== undefined;
        };
        for (const { type, node, justification } of sourceCode.getDisableDirectives().directives) {
          if (type === "enable" || justification?.trim() || reasonAbove(node)) continue;
          context.report({
            loc: node.loc,
            message:
              "Say why: end the directive with `-- reason` or put a comment on the line above.",
          });
        }
        for (const comment of comments) {
          const rest = TYPE_DIRECTIVE.exec(comment.value)?.[1];
          if (rest === undefined || rest.replace(/^[\s:-]+/u, "").trim() || reasonAbove(comment))
            continue;
          context.report({
            loc: comment.loc,
            message:
              "Say why: write the reason after the directive or in a comment on the line above.",
          });
        }
      },
    };
  },
};
