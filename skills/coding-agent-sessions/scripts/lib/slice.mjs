// A piece of one JSON-lines transcript from its beginning or its end. Only the asked bytes are read, so a transcript of
// hundreds of megabytes costs as little as a short one. Cut lines at the edge are left out; every event keeps its place.
import { open } from "node:fs/promises";
import { parseJson } from "./common.mjs";

export const SLICE_BYTES = 32_768;
export const SLICE_LIMIT = 1_048_576;
const NEWLINE = 10;

/** The bytes from `start` on; the byte before them tells whether they begin a line. */
async function windowOf(path, side, maxBytes) {
	const file = await open(path, "r");
	try {
		const { size } = await file.stat();
		const start = side === "head" ? 0 : Math.max(0, size - maxBytes);
		const lead = start > 0 ? 1 : 0;
		const buffer = Buffer.alloc(Math.min(maxBytes, size) + lead);
		const { bytesRead } = await file.read(buffer, 0, buffer.length, start - lead);
		return { size, start, bytes: buffer.subarray(lead, bytesRead), whole: lead === 0 || buffer[0] === NEWLINE };
	} finally {
		await file.close();
	}
}

export async function slice(path, side, maxBytes = SLICE_BYTES) {
	const { size, start, bytes, whole } = await windowOf(path, side, maxBytes);
	const toEnd = start + bytes.length >= size;
	let at = 0;
	if (!whole) {
		const cut = bytes.indexOf(NEWLINE);
		at = cut < 0 ? bytes.length : cut + 1;
	}
	const first = at;
	const events = [];
	while (at < bytes.length) {
		const newline = bytes.indexOf(NEWLINE, at);
		if (newline < 0 && !toEnd) break;
		const end = newline < 0 ? bytes.length : newline;
		const record = parseJson(bytes.toString("utf8", at, end));
		if (record !== undefined) events.push({ byte: start + at, record });
		at = Math.min(end + 1, bytes.length);
	}
	const truncated = start + first > 0 || start + at < size;
	const found = { path, from: side, range: { start_byte: start + first, end_byte: start + at, file_bytes: size }, truncated, events };
	if (events.length === 0 && truncated) found.hint = maxBytes < SLICE_LIMIT ? `no whole line fits into ${maxBytes} bytes; ask for more with --max-bytes (at most ${SLICE_LIMIT})` : `the line at this end is longer than ${SLICE_LIMIT} bytes; read the file itself`;
	return found;
}
