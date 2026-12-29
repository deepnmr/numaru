// Models the person never wants used, by name or by pattern.

/** `*` stands for any run of characters, `/` included; case does not count. */
function expression(pattern: string): RegExp {
  return new RegExp(`^${pattern.split("*").map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&")).join(".*")}$`, "i");
}

/**
 * The pattern that keeps `provider/model` out, or undefined. A pattern with a slash may match the whole name; every
 * pattern is matched against the model id, and against each tail after a slash, since a gateway serves ids like
 * `vendor/model` itself.
 */
export function excludedBy(model: string, patterns: readonly string[] | undefined): string | undefined {
  const tails: string[] = [];
  for (let at = model.indexOf("/"); at !== -1; at = model.indexOf("/", at + 1)) tails.push(model.slice(at + 1));
  if (tails.length === 0) tails.push(model);
  return patterns?.find((raw) => {
    const pattern = raw.trim();
    if (pattern === "") return false;
    const test = expression(pattern);
    return (pattern.includes("/") ? [model, ...tails] : tails).some((subject) => test.test(subject));
  });
}
