// Text of a terminal: how wide it is, how to cut it, and short forms of numbers.

const none = /[\p{M}\p{Cf}]/u;
const wide = /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3040-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1faff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
const cells = (char: string) => (none.test(char) ? 0 : wide.test(char) ? 2 : 1);

/**
 * Names of files, arguments of tools and text of helpers come from outside. Control characters could move the cursor or
 * break a line in two, and marks for the direction of writing could make a name read as another one.
 */
export const clean = (text: string): string => text.replace(/[\t\n\v\f\r\u0085]+/g, " ").replace(/[\p{Cc}\u061c\u200e\u200f\u202a-\u202e\u2066-\u2069]/gu, "");

export function widthOf(text: string): number {
  let width = 0;
  for (const char of text) width += cells(char);
  return width;
}
function head(text: string, width: number): string {
  let used = 0;
  let end = 0;
  for (const char of text) {
    used += cells(char);
    if (used > width) break;
    end += char.length;
  }
  return text.slice(0, end);
}
/** At most `width` cells; what is cut off is marked at the end, or at the start for paths. */
export function cut(text: string, width: number, keepEnd = false): string {
  if (width <= 0) return "";
  if (widthOf(text) <= width) return text;
  if (!keepEnd) return `${head(text, width - 1)}…`;
  const reversed = [...text].reverse().join("");
  return `…${[...head(reversed, width - 1)].reverse().join("")}`;
}
export const pad = (text: string, width: number): string => text + " ".repeat(Math.max(0, width - widthOf(text)));

/** Lines of at most `width` cells, broken at spaces where there are some. */
export function wrapText(text: string, width: number): string[] {
  return text.split("\n").flatMap((paragraph) => {
    const lines: string[] = [];
    let rest = clean(paragraph);
    while (widthOf(rest) > width) {
      const part = head(rest, width) || [...rest][0]!;
      const space = rest[part.length] === " " ? part.length : part.lastIndexOf(" ");
      const end = space > 0 ? space : part.length;
      lines.push(rest.slice(0, end));
      rest = rest.slice(end).trimStart();
    }
    return [...lines, rest];
  });
}

const eighths = ["", "▏", "▎", "▍", "▌", "▋", "▊", "▉"];
/** A bar for a share of 0 to 1. `mark` is a point of comparison in it. */
export function bar(share: number, width: number, mark?: number): string {
  if (width <= 0) return "";
  const bounded = Math.min(1, Math.max(0, Number.isFinite(share) ? share : 0));
  // Something must be seen as soon as there is something.
  const steps = Math.max(bounded > 0 ? 1 : 0, Math.round(bounded * width * 8));
  const drawn = [...`${"█".repeat(Math.floor(steps / 8))}${eighths[steps % 8]}`.padEnd(width, "░")];
  if (mark !== undefined) drawn[Math.min(width - 1, Math.floor(Math.min(1, Math.max(0, mark)) * width))] = "┊";
  return drawn.join("");
}

const short = (value: number) => String(Math.round(value * 10) / 10);
export function tokens(value: number): string {
  if (value < 1000) return String(Math.round(value));
  if (value < 999_950) return `${short(value / 1000)}K`;
  return value < 999_950_000 ? `${short(value / 1_000_000)}M` : `${short(value / 1_000_000_000)}B`;
}
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.floor(ms / 1000));
  const two = (value: number) => String(value).padStart(2, "0");
  if (seconds < 60) return `${seconds}s`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m${two(seconds % 60)}`;
  return `${Math.floor(seconds / 3600)}h${two(Math.floor(seconds / 60) % 60)}`;
}
export const money = (value: number): string => (value <= 0 ? "$0" : `$${value < 10 ? value.toFixed(2) : value < 1000 ? value.toFixed(1) : Math.round(value)}`);
