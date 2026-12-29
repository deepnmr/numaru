// After pingdotgg/t3code (MIT, see LICENSE). Strings, template parts and JSX text are product copy; comments are not.
const DASH = "\u2014";
const MESSAGE = "No em dashes in product copy. Use a period, comma, colon, or parentheses instead.";

export default {
  meta: {
    type: "suggestion",
    docs: { description: "No em dash in a string or JSX text that people or agents read." },
  },
  create(context) {
    const look = (node, text) => {
      if (typeof text === "string" && text.includes(DASH))
        context.report({ node, message: MESSAGE });
    };
    return {
      Literal: (node) => look(node, node.value),
      TemplateElement: (node) => look(node, node.value.cooked),
      JSXText: (node) => look(node, node.value),
    };
  },
};
