// Lexical ranking of the stored notes. It leans towards finding too much: the resident judge decides what matters.

export interface Note {
  name: string;
  description: string;
  body: string;
}

const common = new Set(
  (
    "a an and are as at be but by can do does for from has have how i if in into is it its me my no not of on or " +
    "our so that the their then there this to use was we what when which will with you your please file files"
  ).split(" "),
);
const cjk = /[\p{Script=Hangul}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]+/gu;

/** Words of a text. Korean, Chinese and Japanese runs become two-character pieces, so inflected forms still meet. */
export function terms(text: string): string[] {
  const found: string[] = [];
  const lower = text.normalize("NFC").toLowerCase();
  for (const [run] of lower.matchAll(cjk)) {
    const letters = [...run];
    if (letters.length === 1) found.push(run);
    for (let i = 0; i + 1 < letters.length; i++)
      found.push(letters[i]! + letters[i + 1]!);
  }
  for (const word of lower.replace(cjk, " ").split(/[^\p{L}\p{N}]+/u)) {
    if (word.length < 2 || common.has(word)) continue;
    found.push(word.length > 4 ? word.replace(/(?:ing|ed|es|s)$/, "") : word);
  }
  return found;
}

/** Best first (BM25). `extra` holds related words that count for less than a word of the query. */
export function rank<T extends Note>(
  notes: readonly T[],
  query: string,
  limit: number,
  extra: readonly string[] = [],
): T[] {
  const wanted = new Map<string, number>();
  for (const term of terms(extra.join(" "))) wanted.set(term, 0.4);
  for (const term of terms(query)) wanted.set(term, 1);
  if (wanted.size === 0 || notes.length === 0) return [];
  const documents = notes.map((note) => {
    const words = terms(
      `${note.name} ${note.name} ${note.description} ${note.description} ${note.body}`,
    );
    const counts = new Map<string, number>();
    for (const word of words) counts.set(word, (counts.get(word) ?? 0) + 1);
    return { note, counts, length: words.length };
  });
  const average =
    documents.reduce((sum, entry) => sum + entry.length, 0) / documents.length || 1;
  const needed = Math.min(2, wanted.size);
  const phrase = query.normalize("NFC").toLowerCase().replace(/\s+/g, " ").trim();
  return documents
    .map(({ note, counts, length }) => {
      let score = 0;
      let hits = 0;
      for (const [term, weight] of wanted) {
        const count = counts.get(term);
        if (count === undefined) continue;
        hits++;
        const holding = documents.filter((entry) => entry.counts.has(term)).length;
        const rarity = Math.log(1 + (documents.length - holding + 0.5) / (holding + 0.5));
        score +=
          (weight * rarity * count * 2.2) /
          (count + 1.2 * (0.25 + (0.75 * length) / average));
      }
      if (
        phrase.includes(" ") &&
        `${note.name} ${note.description} ${note.body}`.toLowerCase().replace(/\s+/g, " ").includes(phrase)
      )
        score += 1000;
      return { note, score, hits };
    })
    .filter((entry) => entry.hits >= needed)
    .sort((a, b) => b.score - a.score)
    .slice(0, limit)
    .map((entry) => entry.note);
}
