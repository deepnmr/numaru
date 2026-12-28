// Decides whether a message asks for ultrawork. A word that is quoted, relayed, forbidden or part of a longer name
// is a mention, not a request.

/** Covers text without moving anything: positions stay valid and words never join across a gap. */
const cover = (text: string) => text.replace(/[^\r\n]/g, "\0");

function coverFences(text: string): string {
  let open: { mark: string; length: number } | undefined;
  return text
    .split("\n")
    .map((line) => {
      const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/.exec(line.replace(/\r$/, ""));
      if (open) {
        if (fence && fence[1]![0] === open.mark && fence[1]!.length >= open.length && !fence[2]!.trim())
          open = undefined;
        return cover(line);
      }
      if (!fence) return line;
      open = { mark: fence[1]![0]!, length: fence[1]!.length };
      return cover(line);
    })
    .join("\n");
}

/** The parts of a message that are the user's own words. */
export function ownWords(text: string): string {
  // "[REPORT] ...", "[a -> b] ..." and "Name (id), you:" open a message somebody else wrote.
  if (
    /^\s*\[(?:[A-Z][A-Z0-9_-]{2,}|[\w.-]+ -> [\w.-]+)\]/.test(text) ||
    /^\s*[A-Z][\w.-]{0,30} \([^()\s]{1,40}\)(?:,| to) [\w.-]{1,40}:/.test(text)
  )
    return cover(text);
  return coverFences(text.replace(/<(ultrawork-mode|numaru-[a-z-]+)>[\s\S]*?<\/\1>/gi, cover))
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, cover)
    .replace(/^ {0,3}>.*$/gm, cover)
    .replace(/"[^"\n]*"|“[^”\n]*”/g, cover)
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/[^\s<>"'`]+/gi, cover)
    .replace(
      /\b(?:do\s+not|don['’]?t|never)\s+(?:load|use|run|invoke|start|trigger|arm|enable)\b[^.;:!?\n]*?(?=[.;:!?\n]|\s(?:but|then|instead|however)\b|\s[—–-]\s|$)/gi,
      cover,
    )
    .replace(/[^\s.;:!?\n,]*(?:ulw|ultrawork)[^\s.;:!?\n]*\s*(?:은|는|을|를)?\s*(?:쓰지|사용하지|켜지|실행하지|돌리지)\s*(?:마|말)/gi, cover);
}

const before = String.raw`(?<![A-Za-z0-9][-_.]|[/\\]|[A-Za-z0-9_])`;
const chained = String.raw`(?:loop|plan|research|execute|mass)(?![-_.]?[A-Za-z0-9])`;
// Korean particles may follow directly ("ulw로"), so the end is "no Latin letter or digit", not a word boundary.
const after = String.raw`(?![A-Za-z0-9_])(?![-_](?!${chained})[A-Za-z0-9]|\.[A-Za-z0-9])(?![-_.]?[A-Za-z0-9]*[/\\])`;
const name = (body: string) => new RegExp(before + body + after, "i");
const mass = String.raw`(?:mass[\s-]*ulw|ulw[\s-]*mass|mulw)`;

const trigger = name("(?:ultrawork|ulw)");
const workflows: readonly [string, RegExp][] = [
  ["mass-ulw", name(mass)],
  ["ulw-plan", name(String.raw`ulw[\s-]*plan`)],
  ["ulw-loop", name(String.raw`ulw[\s-]*loop`)],
  ["ulw-execute", name(String.raw`ulw[\s-]*execute`)],
  ["ulw-research", name(String.raw`(?:ulw|${mass})[\s-]*research`)],
];

export function readRequest(text: string): { ultrawork: boolean; workflows: string[] } {
  // The name of a /skill: command is not an argument; only what follows it can ask for more.
  const command = /^\/skill:(\S+)/.exec(text);
  const visible = ownWords(command ? cover(command[0]) + text.slice(command[0].length) : text);
  return {
    ultrawork: trigger.test(visible) && command?.[1] !== "ultrawork",
    workflows: workflows.filter(([skill, pattern]) => skill !== command?.[1] && pattern.test(visible)).map(([skill]) => skill),
  };
}
