// Text of somebody else on its way to a terminal: another session, a file, a program.

// oxlint-disable-next-line no-control-regex
const sequences = /(?:\u001b[\]P^_X]|[\u0090\u0098\u009d-\u009f])[^\u0007\u001b\u009c\n]{0,4096}(?:\u0007|\u001b\\|\u009c)|(?:\u001b\[|\u009b)[0-?]*[ -/]*[@-~]?|\u001b[ -/]*[0-~]?/g;
/** Single control characters, and the marks that make text read in another order than it is written. */
// oxlint-disable-next-line no-control-regex
const controls = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u200e\u200f\u202a-\u202e\u2066-\u2069]/g;

/** Takes out what a terminal would obey instead of show. Line breaks and tabs stay. */
export const forTerminal = (text: string): string =>
  text
    .replace(sequences, "")
    .replace(/\r\n/g, "\n")
    .replace(controls, "");
/** The same for a place that has only one line. */
export const lineForTerminal = (text: string): string => forTerminal(text.replace(/\s+/g, " ")).trim();

/** For a report that has one line for each finding: nothing is taken out, but what has no glyph of its own is shown as its code. */
export const visibleForTerminal = (text: string): string =>
  text.replace(/[\p{Zl}\p{Zp}\p{Cc}\p{Cf}\p{Cs}]/gu, (glyphless) => {
    const digits = glyphless.codePointAt(0)!.toString(16);
    if (digits.length > 4) return `\\u{${digits}}`;
    return `\\u${"0000".slice(digits.length)}${digits}`;
  });
