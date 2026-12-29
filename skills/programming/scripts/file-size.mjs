// The size rule of the TypeScript, Rust and Go checkers of the `programming` skill: more than 250 lines of code in one
// file, unless one of its first 10 lines says  // allow: SIZE_OK — <reason>
const LIMIT = 250;
const MARKER_LINES = 10;
const MARKER = /\/\/\s*allow:\s*SIZE_OK[\s:–—-]+\S/;

/** Lines that hold more than blanks and comments. Comment signs inside strings do not count as comments. */
export function pureLines(text, { multiline = "`", regex = false } = {}) {
	let count = 0;
	let open = "";
	for (const line of text.split("\n")) {
		let code = false;
		if (open !== "*/" && open !== multiline) open = "";
		for (let index = 0; index < line.length; index++) {
			const char = line[index];
			if (open === "*/") {
				if (line.startsWith("*/", index)) {
					open = "";
					index++;
				}
			} else if (open !== "") {
				if (!/\s/.test(char)) code = true;
				if (char === "\\") index++;
				else if (char === open) open = "";
			} else if (line.startsWith("//", index)) break;
			else if (line.startsWith("/*", index)) {
				open = "*/";
				index++;
			} else {
				if (!/\s/.test(char)) code = true;
				if (char === '"' || char === multiline) open = char;
				else if (regex && char === "/") index = endOfRegex(line, index);
				else if (char === "'" && line.indexOf("'", index + 1) !== -1) open = char;
			}
		}
		if (code) count++;
	}
	return count;
}

/** A quote or a backtick inside /.../ opens no string. A slash after a value divides; then the place itself comes back. */
function endOfRegex(line, start) {
	if (!/(?:^|[(,=:[!&|?{};>]|\breturn)\s*$/.test(line.slice(0, start))) return start;
	return start + (/^\/(?:\\.|\[(?:\\.|[^\]\\])*\]|[^/\\[])+\//.exec(line.slice(start))?.[0].length ?? 1) - 1;
}

/** What is wrong with the size of a file, or undefined. */
export function sizeProblem(text, options) {
	const lines = pureLines(text, options);
	if (lines <= LIMIT || text.split("\n").slice(0, MARKER_LINES).some((line) => MARKER.test(line))) return undefined;
	return `${lines} lines of code, more than ${LIMIT}; split the file by what its parts own, or give the reason in its first ${MARKER_LINES} lines: // allow: SIZE_OK — <reason>`;
}
