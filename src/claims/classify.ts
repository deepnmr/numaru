// Finds what a final answer claims: that checks pass, that something is done, exists or works. Quoted text, code and
// quoted reports are not the answer's own words and are left out.

export type ClaimKind = "test" | "typecheck" | "lint" | "build" | "run" | "exists" | "done";

export interface Claim {
  kind: ClaimKind;
  /** Said with a should, probably or 아마. */
  hedged: boolean;
  /** The answer itself says that it did not check. */
  admitted: boolean;
  /** Quotes a concrete result such as "12 passed" or "exit 0". */
  reported: boolean;
  /** The counts of passing tests it quotes, as in "12 passed". */
  figures: number[];
  sentence: string;
  rule: string;
}

// The patterns read text in which quotes and code are already NUL, so `[^.\n\0]` stays in one visible clause. Korean
// needs no \b, which does not work after Hangul anyway.
const rules: { id: string; kind: ClaimKind; pattern: RegExp }[] = [
  { id: "test.none-failed", kind: "test", pattern: /\b(?:0|zero|no)\s+(?:tests?\s+)?(?:failed|failures?|failing)\b/i },
  { id: "test.all-pass", kind: "test", pattern: /\ball\s+(?:\d+\s+)?(?:tests?|specs?|checks?)\s+(?:now\s+)?(?:pass(?:ed|ing|es)?|green)\b/i },
  { id: "test.n-of-n", kind: "test", pattern: /(?<![\w.])(\d+)\s*(?:\/|of)\s*\1\s+(?:tests?\s+)?(?:pass(?:ed|ing)?|green|통과)/i },
  { id: "test.count-pass", kind: "test", pattern: /(?<![\w.])[1-9]\d*\s+(?:tests?\s+)?pass(?:ed|ing)?\b/i },
  {
    id: "test.tests-pass",
    kind: "test",
    pattern: /\b(?:tests?|specs?|test suite)\b[^.\n\0]{0,30}?\b(?:pass(?:es|ed|ing)?|(?:are|is|stays?|now)\s+green|succeed(?:s|ed)?)\b/i,
  },
  { id: "test.ci-green", kind: "test", pattern: /\b(?:ci|pipeline|checks)\b[^.\n\0]{0,20}?\b(?:pass(?:es|ed)?|green|succeed(?:s|ed)?)\b/i },
  { id: "test.will-pass", kind: "test", pattern: /\b(?:should|will|would)\s+(?:now\s+|still\s+|all\s+)?pass\b/i },
  {
    id: "typecheck.clean",
    kind: "typecheck",
    pattern: /\b(?:type ?check(?:s|ing|er)?|tsc|tsgo|mypy|pyright|types)\b[^.\n\0]{0,20}?\b(?:pass(?:es|ed)?|clean|green|ok|succeed(?:s|ed)?)\b/i,
  },
  { id: "typecheck.no-errors", kind: "typecheck", pattern: /\bno\s+(?:type|ts|typescript|compiler?)\s+errors?\b/i },
  {
    id: "lint.clean",
    kind: "lint",
    pattern: /\b(?:lint(?:er|ing)?|eslint|clippy|ruff|biome)\b[^.\n\0]{0,20}?\b(?:pass(?:es|ed)?|clean|green|ok)\b|\bno\s+lint\s+(?:errors?|warnings?)\b/i,
  },
  { id: "build.ok", kind: "build", pattern: /\b(?:builds?|compiles?|compilation)\b[^.\n\0]{0,15}?\b(?:pass(?:es|ed)?|succeed(?:s|ed)?|green|works|ok|cleanly|fine)\b/i },
  { id: "run.works", kind: "run", pattern: /\b(?:works|is working|runs|ran)\s+(?:as expected|correctly|end[- ]to[- ]end|fine|without (?:an )?errors?)\b/i },
  { id: "run.verified", kind: "run", pattern: /\b(?:verified|confirmed)\s+(?:that\s+)?(?:it|this|the (?:fix|change))\s+works\b/i },
  { id: "exists.already", kind: "exists", pattern: /\balready\s+(?:exists?|implemented|in place|supported|handled|present|wired(?: up)?)\b/i },
  { id: "done.leading", kind: "done", pattern: /^(?:done|completed?|finished|fixed|implemented|verified|confirmed|all (?:set|done|good))\b/i },
  { id: "test.ko-zero-fail", kind: "test", pattern: /실패\s*:?\s*0(?![0-9])|실패\s*(?:없|0건)/ },
  { id: "test.ko-tests", kind: "test", pattern: /(?:테스트|시험)[^.\n\0]{0,15}(?:통과|성공)/ },
  { id: "test.ko-all", kind: "test", pattern: /(?:모두|전부|다)\s*(?:통과|성공)/ },
  { id: "test.ko-passed", kind: "test", pattern: /통과(?:했|합니다|해요|함|됐|된다|되었)/ },
  { id: "test.ko-count", kind: "test", pattern: /(?<![0-9])[1-9]\d*\s*(?:개|건)?\s*(?:모두\s*)?통과/ },
  { id: "typecheck.ko", kind: "typecheck", pattern: /타입\s*(?:체크|검사)[^.\n\0]{0,12}(?:통과|성공|깨끗)|타입\s*(?:에러|오류)\s*(?:없|0)/ },
  { id: "lint.ko", kind: "lint", pattern: /린트[^.\n\0]{0,12}(?:통과|성공|깨끗)|린트\s*(?:에러|오류|경고)\s*(?:없|0)/ },
  { id: "build.ko", kind: "build", pattern: /빌드[^.\n\0]{0,12}(?:성공|통과|됩니다|됐|돼요|된다)/ },
  { id: "run.ko", kind: "run", pattern: /(?:정상(?:적으로)?|잘|문제\s*없이)\s*(?:동작|작동|돌아)/ },
  { id: "exists.ko", kind: "exists", pattern: /이미\s*(?:있|존재|구현|되어|돼|지원|반영|들어|처리)/ },
  // A sentence about something that ends or is complete is no report that the work is done: the word must stand alone.
  { id: "done.ko-leading", kind: "done", pattern: /^(?:(?:구현 |수정 |확인 )?완료(?=\s*[.!:\u3002]|\s*$|했|됐|되었|입니다|합니다|예요|이에요|됨)|끝(?=\s*[.!:\u3002]|\s*$)|끝났|끝냈|끝남|다 됐)/ },
  { id: "done.ko", kind: "done", pattern: /완료(?:했|됐|되었|입니다|됨)|끝났(?:어요|습니다|다)|마쳤(?:어요|습니다|다)/ },
];

/** Its own words deny a failure: the denial must not count as a negation of the claim. */
const denying = new Set(["test.none-failed", "test.ko-zero-fail", "typecheck.no-errors", "typecheck.ko", "lint.ko"]);
const failures = /(?<![0-9])[1-9]\d*\s*(?:tests?\s+)?(?:failed|failures?|failing)\b|실패\s*:?\s*[1-9]|(?<![0-9])[1-9]\d*\s*(?:개|건)?\s*실패/i;
/** "1288 of 1289 pass" reports that one did not. */
const share = /(?<![\w.])(\d+)\s*(?:\/|of)\s*(\d+)\s+(?:tests?\s+)?(?:pass(?:ed|ing)?|green|통과)/gi;
const someFailed = (text: string) => [...text.matchAll(share)].some((match) => match[1] !== match[2]);
const figure = /(?<![\w./])(\d+)\s*(?:개|건)?\s*(?:tests?\s+)?(?:pass(?:ed|ing)?\b|통과)/gi;
const negation = /\b(?:not|never|cannot|no longer|nor)\b|n't\b/i;
const failureAfter = /\b(?:fail(?:s|ed|ing|ures?)?|broken|red)\b/i;
const koNegation = /않|못|아니|(?:^|\s)안\s|미(?:통과|완료|구현|검증|반영)|불통과|실패(?:하|했|해|함|입니다|예요|중)|(?:에러|오류)가\s*(?:나|발생)/;
const admission =
  /\b(?:not (?:yet )?(?:been )?(?:run|ran|verified|tested|checked|executed)|(?:haven't|have not|hasn't|has not|didn't|did not|couldn't|could not|wasn't able to)\s+(?:yet\s+)?(?:run|verify|test|check|execute|re-?run)|untested|unverified|without (?:running|testing|verifying))\b/i;
const koAdmission = /아직\s*(?:안|못)|(?:안|못)\s*(?:돌렸|돌려|돌림|해\s*봤|실행)|돌리지\s*(?:않|못)|실행(?:하지|은)?\s*(?:않|못|안)|미검증|미확인|(?:검증|확인)(?:하지|은|도)?\s*(?:전|안|못)|(?:검증|확인)되지\s*않/;
const hedge = /\b(?:should|would|ought to|expected to|likely|probably|presumably|i think|i believe|i assume|might|may)\b|거예요|겁니다|것\s*같|거\s*같|듯|아마|예상/i;
const conditional = /\b(?:if|once|when|whenever|whether|until|unless|as soon as)\b|(?:하|되|으|이|라)면(?=[\s,.]|$)|(?:할|될)\s*때|(?:았|었|였)?는지(?:는|도|를)?(?=[\s,.]|$)/i;
/** A line that hands work on, not one that reports it. */
const handoff = /^(?:ask|now|next|todo|wanted):/i;
const reported = /(?<![\w.])\d+\s*(?:\/\s*\d+|pass(?:ed|ing)?|tests?|fail(?:ed|ures?)?)\b|(?<![\w.])\d+\s+of\s+\d+\b|(?<![\w.])\d+\s*(?:개|건)|\bexit(?:ed)?\s*(?:code\s*)?0\b/i;
const marker = /^[\s\0]*(?:[-*\u2022]|\d+[.)]|[\u2705\u2714\u2611]\uFE0F?)?\s*/;
const quoted = [/```[\s\S]*?(?:```|$)/g, /`[^`\n]*`/g, /"[^"\n]*"/g, /\u201C[^\u201D\n]*\u201D/g, /\u2018[^\u2019\n]*\u2019/g, /[\u300C\u300E][^\u300D\u300F\n]*[\u300D\u300F]/g, /^>.*$/gm];

/** The text with code, quotes and quoted lines turned into NUL, line breaks kept, so positions stay the same. */
export function masked(text: string): string {
  let out = text;
  for (const pattern of quoted) out = out.replace(pattern, (region) => region.replace(/[^\n]/g, "\0"));
  return out;
}

/** Sentences as [start, end): a line break, or . ! ? and 。 before a space or the end. */
export function sentences(text: string): [number, number][] {
  const spans: [number, number][] = [];
  let start = 0;
  for (let at = 0; at <= text.length; at++) {
    const char = text[at];
    const terminal = char !== undefined && /[.!?\u3002]/.test(char) && (at + 1 === text.length || /\s/.test(text[at + 1] ?? ""));
    if (at < text.length && char !== "\n" && !terminal) continue;
    const end = terminal ? at + 1 : at;
    if (text.slice(start, end).replace(/[\s\0]/g, "") !== "") spans.push([start, end]);
    start = end;
  }
  return spans;
}

export function claims(text: string): Claim[] {
  const plain = masked(text);
  const spans = sentences(plain);
  const found: Claim[] = [];
  spans.forEach(([start, end], index) => {
    const sentence = plain.slice(start, end);
    const lead = marker.exec(sentence)?.[0].length ?? 0;
    const body = sentence.slice(lead).trimEnd();
    if (handoff.test(body) || conditional.test(sentence)) return;
    const noTests = failures.test(body) || someFailed(body);
    for (const rule of rules) {
      if (noTests && rule.kind === "test") continue;
      const match = rule.pattern.exec(body);
      if (!match) continue;
      const near = spans
        .slice(Math.max(0, index - 1), index + 2)
        .map(([from, to]) => plain.slice(from, to))
        .join(" ");
      const admitted = admission.test(near) || koAdmission.test(near);
      const rest = denying.has(rule.id) ? body.slice(0, match.index) + " ".repeat(match[0].length) + body.slice(match.index + match[0].length) : body;
      const negated = negation.test(rest) || koNegation.test(rest) || failureAfter.test(body.slice(match.index + match[0].length));
      if (!admitted && negated) return;
      const figures = [...body.matchAll(figure)].map((found) => Number(found[1]));
      found.push({ kind: rule.kind, hedged: hedge.test(sentence), admitted, reported: reported.test(sentence), figures, sentence: text.slice(start, end).trim(), rule: rule.id });
      return;
    }
  });
  return found;
}
