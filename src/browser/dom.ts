// This fixed function is the only DOM extraction script. Callers cannot supply code.
export function inspectPage() {
  const nodes = [
    ...document.querySelectorAll(
      "button,a,input,textarea,select,[role],[contenteditable=true]",
    ),
  ].slice(0, 2000);
  return {
    title: document.title.slice(0, 300),
    text: document.body.innerText.slice(0, 20000),
    url:
      location.protocol === "data:"
        ? "data:[document]"
        : location.origin + location.pathname,
    elements: nodes.map((node, index) => {
      const input = node instanceof HTMLInputElement;
      const role =
        node.getAttribute("role") ??
        {
          BUTTON: "button",
          A: "link",
          INPUT: "textbox",
          TEXTAREA: "textbox",
          SELECT: "combobox",
        }[node.tagName] ??
        "generic";
      const name =
        node.getAttribute("aria-label") ??
        (input
          ? [...(node.labels ?? [])].map((label) => label.textContent).join(" ")
          : node.textContent) ??
        "";
      const rawDestination =
        node instanceof HTMLAnchorElement
          ? node.href
          : node instanceof HTMLButtonElement || input
            ? node.formAction || node.form?.action || ""
            : "";
      let destination: string;
      try {
        const url = new URL(rawDestination);
        destination =
          url.protocol === "data:"
            ? "data:[document]"
            : url.origin + url.pathname;
      } catch {
        destination = "";
      }
      return {
        index,
        role: role.slice(0, 100),
        name: name.trim().slice(0, 300),
        inForm:
          ("form" in node && node.form !== null) ||
          node.closest("form") !== null,
        tag: node.tagName.toLowerCase(),
        visibleText: (node.textContent ?? "").trim().slice(0, 300),
        inputType: input || node instanceof HTMLButtonElement ? node.type : "",
        destination,
        formMethod:
          node instanceof HTMLButtonElement || input
            ? node.formMethod || node.form?.method || ""
            : "",
      };
    }),
  };
}
export const elementSelector =
  "button,a,input,textarea,select,[role],[contenteditable=true]";
