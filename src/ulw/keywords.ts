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

const party = String.raw`[\w.:@#-]+`;
/**
 * How a message opens that somebody else wrote: "[REPORT] ...", "[a -> b] ...", "[a via b -> c, PR#1] ..." and
 * "Name (id), you:". An arrow between longer phrases ("[step 1 -> step 2]") names no sender.
 */
const relayed = [
  new RegExp(String.raw`^\s*\[(?:[A-Z][A-Z0-9_-]{2,}|${party}(?: via ${party})* -> ${party}[^\]\n]{0,160})\]`),
  /^\s*[A-Z][\w.-]{0,30} \([^()\s]{1,40}\)(?:,| to) [\w.-]{1,40}:/,
];

// The names somebody may rule out, alone or as a list with a conjunction. A comma without one ends the list:
// "no ulw-loop, just ulw this" still asks for ultrawork.
const ruledOut = String.raw`(?:mulw|(?:mass[\s-]?)?(?:ulw|ultrawork))(?:[\s_-]*(?:loop|plan|research|execute|mass))?\b`;
const without = new RegExp(
  String.raw`\b(?:no|not|never|do\s+not|don['’]?t|without|avoid(?:ing)?|skip(?:ping)?|instead\s+of)\s+` +
    String.raw`(?:(?:the|an?|using|use\s+of)\s+)?${ruledOut}(?:(?:\s*,\s*${ruledOut})*\s*(?:,\s*)?(?:or|and|nor|/)\s*${ruledOut})?`,
  "gi",
);
// The same in Korean, where the names come first: "ulw 쓰지 마", "ulw나 ulw-loop 없이", "ulw loop 말고".
// Every repetition is bounded, because this runs over whole pasted files.
const koreanName = String.raw`(?:ulw|ultrawork)[^\s.;:!?,]{0,40}(?:\s{1,4}(?:loop|plan|research|execute|mass)[^\s.;:!?,]{0,10})?`;
const withoutKorean = new RegExp(
  String.raw`(?:(?:ulw|ultrawork)[\w-]{0,20}(?:이?나|이?랑|와|과|하고)\s{1,4}(?:mass[\s-])?){0,4}${koreanName}\s{0,4}(?:은|는|을|를)?\s{0,4}` +
    String.raw`(?:(?:쓰지|사용하지|켜지|실행하지|돌리지|하지)\s{0,4}(?:마|말|않)|없이|말고|빼고|대신|금지)`,
  "gi",
);

/** The parts of a message that are the user's own words. */
export function ownWords(text: string): string {
  if (relayed.some((opening) => opening.test(text))) return cover(text);
  return coverFences(text.replace(/<(ultrawork-mode|numaru-[a-z-]+)>[\s\S]*?<\/\1>/gi, cover))
    .replace(/(?<!`)(`+)(?!`)[\s\S]*?(?<!`)\1(?!`)/g, cover)
    .replace(/^ {0,3}>.*$/gm, cover)
    .replace(/"[^"\n]*"|“[^”\n]*”/g, cover)
    // An apostrophe inside a word ("don't", "it's") opens nothing.
    .replace(/(?<![\w'])'[^'\n]{1,200}'(?!\w)|‘[^’\n]{1,200}’/g, cover)
    .replace(/\b[a-z][a-z0-9+.-]{0,30}:\/\/[^\s<>"'`]+/gi, cover)
    .replace(
      /\b(?:do\s+not|don['’]?t|never)\s+(?:load|use|run|invoke|start|trigger|arm|enable)\b[^.;:!?\n]*?(?=[.;:!?\n]|\s(?:but|then|instead|however)\b|\s[—–-]\s|$)/gi,
      cover,
    )
    .replace(without, cover)
    .replace(withoutKorean, cover);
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

/** What may stand before a request without changing it: the marks of pasted pictures and texts. */
const pasted = /^\s*(?:\[(?:Image|Pasted text)\b[^\]\n]*\]\s*)*/;
// A name in the middle of a sentence may only be talked about. These forms are orders, and only these: the command,
// one of five verbs with the name right behind it, or the name with one Korean request that ends the sentence.
const ordered = (command: string, called: string) =>
  new RegExp(
    [
      String.raw`^/(?:skill:)?${command}(?=\s|$)`,
      String.raw`^(?:run|start|use|do|execute)\s+${called}(?=\s*(?:$|[,!:;\n\0]|\.(?:\s|$)|(?:to|on|for|with|and|now|here)\b))`,
      String.raw`^${called}\s*(?:(?:으로|로|를|을)\s*)?(?:(?:돌려|실행해|써|해) ?줘|돌려|실행해)(?=\s*(?:[.!\n]|$))`,
    ].join("|"),
    "i",
  );
const orders: readonly [string, RegExp][] = [
  ["mass-ulw", ordered("(?:mass-ulw|mulw)", String.raw`${mass}(?:[\s-]*research)?`)],
  ["ulw-research", ordered(String.raw`(?:ulw-research|(?:mass-ulw|mulw)\s+research)`, String.raw`(?:ulw|${mass})[\s-]*research`)],
];

/** A workflow the message names. */
export interface Named {
  name: string;
  /** The form of the message leaves no doubt that it shall run. */
  settled: boolean;
  /** Its procedure is in the message already. */
  loaded: boolean;
}

/** Whether the message brings the text of a skill along: the engine unfolds a command, or a pasted record holds it. */
export const brings = (text: string, skill: string): boolean =>
  // The engine unfolds a command only when a space or the end of the message follows its name.
  new RegExp(`^/skill:${skill}(?: |$)`).test(text) || text.includes(`<skill name="${skill}"`);

export interface Request {
  /** The message asks for ultrawork and does not bring the rules along. */
  ultrawork: boolean;
  /** The rules are in the message itself: a /skill: command the engine unfolds, or a pasted block next to a request. */
  holdsRules: boolean;
  workflows: Named[];
}

export function readRequest(text: string): Request {
  // The name of a /skill: command is not an argument; only what follows it can ask for more.
  const command = /^\/skill:(\S+)/.exec(text);
  const visible = ownWords(command ? cover(command[0]) + text.slice(command[0].length) : text);
  const named = command?.[1] === "ultrawork" || command?.[1] === "ulw";
  const asks = named || trigger.test(visible);
  const unfolds = named && brings(text, command[1]!);
  const holdsRules = asks && (unfolds || /<ultrawork-mode>[\s\S]*<\/ultrawork-mode>/.test(text));
  const words = ownWords(text);
  // A question is no order, whatever it opens with.
  const opening = /[?？]/.test(words) ? undefined : words.replace(pasted, "");
  const settled = (skill: string) => opening !== undefined && orders.some(([name, form]) => name === skill && form.test(opening));
  return {
    ultrawork: asks && !holdsRules,
    holdsRules,
    workflows: workflows
      .filter(([skill, pattern]) => skill === command?.[1] || pattern.test(visible) || settled(skill))
      .map(([name]) => ({ name, settled: settled(name), loaded: brings(text, name) })),
  };
}
