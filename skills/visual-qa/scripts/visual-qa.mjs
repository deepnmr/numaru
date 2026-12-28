#!/usr/bin/env node
// Numbers that tell a reviewer where to look. They are no verdict.
//   node visual-qa.mjs image-diff <reference.png> <actual.png>
//   node visual-qa.mjs tui-check <terminal.txt> [--cols 80]
import { readFileSync, realpathSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { inflateSync } from "node:zlib";

const gridSize = 8;
const wideColumnLimit = 64;
const samples = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };

export class UsageError extends Error {}

/** Reads a PNG into RGBA bytes: 8 bits per sample, or a palette of 1 to 8 bits. */
export function readPng(file) {
	if (file.length < 33 || file.toString("latin1", 0, 8) !== "\x89PNG\r\n\x1a\n") throw new UsageError("not a PNG file");
	const chunks = [];
	for (let at = 8; at + 12 <= file.length; ) {
		const end = at + 8 + file.readUInt32BE(at);
		if (end + 4 > file.length) break;
		chunks.push({ type: file.toString("latin1", at + 4, at + 8), data: file.subarray(at + 8, end) });
		at = end + 4;
	}
	const chunk = (type) => chunks.find((item) => item.type === type)?.data;
	const header = chunk("IHDR");
	if (header?.length !== 13) throw new UsageError("the PNG has no header");
	const [width, height] = [header.readUInt32BE(0), header.readUInt32BE(4)];
	const [depth, color, , , interlaced] = header.subarray(8);
	const channels = samples[color];
	if (!channels || (color === 3 ? ![1, 2, 4, 8].includes(depth) : depth !== 8)) throw new UsageError(`PNG color type ${color} with ${depth} bits is not supported; save it with 8 bits per channel`);
	if (interlaced) throw new UsageError("interlaced PNG files are not supported; save it without interlacing");
	const data = chunks.filter((item) => item.type === "IDAT").map((item) => item.data);
	if (data.length === 0) throw new UsageError("the PNG has no image data");

	const rowBytes = Math.ceil((width * channels * depth) / 8);
	const step = Math.max(1, (channels * depth) >> 3);
	const raw = inflateSync(Buffer.concat(data));
	if (raw.length < height * (rowBytes + 1)) throw new UsageError("the image data of the PNG is cut off");
	const pixels = Buffer.alloc(rowBytes * height);
	for (let y = 0; y < height; y++) {
		const from = y * (rowBytes + 1);
		const row = y * rowBytes;
		const filter = raw[from];
		if (filter > 4) throw new UsageError(`the PNG uses the unknown filter ${filter}`);
		for (let x = 0; x < rowBytes; x++) {
			const left = x >= step ? pixels[row + x - step] : 0;
			const up = y > 0 ? pixels[row + x - rowBytes] : 0;
			const corner = x >= step && y > 0 ? pixels[row + x - rowBytes - step] : 0;
			let guess = [0, left, up, (left + up) >> 1][filter];
			if (guess === undefined) {
				const [toLeft, toUp, toCorner] = [Math.abs(up - corner), Math.abs(left - corner), Math.abs(left + up - 2 * corner)];
				guess = toLeft <= toUp && toLeft <= toCorner ? left : toUp <= toCorner ? up : corner;
			}
			pixels[row + x] = raw[from + 1 + x] + guess;
		}
	}

	const [palette, clear] = [chunk("PLTE"), chunk("tRNS")];
	if (color === 3 && !palette) throw new UsageError("the PNG has no palette");
	const rgba = Buffer.alloc(width * height * 4, 255);
	let transparent = false;
	for (let index = 0; index < width * height; index++) {
		const to = index * 4;
		if (color === 3) {
			const x = index % width;
			const byte = pixels[Math.floor(index / width) * rowBytes + ((x * depth) >> 3)];
			const entry = (byte >> (8 - depth - ((x * depth) & 7))) & ((1 << depth) - 1);
			palette.copy(rgba, to, entry * 3, entry * 3 + 3);
			rgba[to + 3] = clear?.[entry] ?? 255;
		} else {
			const at = index * channels;
			for (let part = 0; part < 3; part++) rgba[to + part] = pixels[at + (channels > 2 ? part : 0)];
			if (channels % 2 === 0) rgba[to + 3] = pixels[at + channels - 1];
			else if (clear && [...Array(channels).keys()].every((part) => clear.readUInt16BE(part * 2) === pixels[at + part])) rgba[to + 3] = 0;
		}
		transparent ||= rgba[to + 3] < 255;
	}
	return { width, height, rgba, transparent };
}

const rounded = (value) => Math.round(value * 10000) / 10000;

export function imageDiff(reference, actual) {
	const [width, height] = [Math.min(reference.width, actual.width), Math.min(reference.height, actual.height)];
	const [columns, rows] = [Math.max(1, Math.min(gridSize, width)), Math.max(1, Math.min(gridSize, height))];
	const cells = Array.from({ length: columns * rows }, () => ({ differs: 0, all: 0 }));
	let diffPixels = 0;
	for (let y = 0; y < height; y++) {
		const line = Math.floor((y * rows) / height) * columns;
		for (let x = 0; x < width; x++) {
			const cell = cells[line + Math.floor((x * columns) / width)];
			cell.all++;
			if (reference.rgba.readUInt32LE((y * reference.width + x) * 4) === actual.rgba.readUInt32LE((y * actual.width + x) * 4)) continue;
			cell.differs++;
			diffPixels++;
		}
	}
	const edge = (index, count, size) => Math.ceil((index * size) / count);
	const hotspots = cells
		.map((cell, index) => {
			const [gridX, gridY] = [index % columns, Math.floor(index / columns)];
			const [x, y] = [edge(gridX, columns, width), edge(gridY, rows, height)];
			return { gridX, gridY, x, y, width: edge(gridX + 1, columns, width) - x, height: edge(gridY + 1, rows, height) - y, diffRatio: cell.all === 0 ? 0 : rounded(cell.differs / cell.all) };
		})
		.filter((_spot, index) => cells[index].differs > 0)
		.sort((a, b) => b.diffRatio - a.diffRatio);
	const totalPixels = width * height;
	const ratio = totalPixels === 0 ? 0 : diffPixels / totalPixels;
	const dimensionsMatch = reference.width === actual.width && reference.height === actual.height;
	const similarityScore = diffPixels > 0 ? Math.min(99, Math.round((1 - ratio) * 100)) : 100;
	return {
		command: "image-diff",
		dimensionsMatch,
		reference: { width: reference.width, height: reference.height },
		actual: { width: actual.width, height: actual.height },
		totalPixels,
		diffPixels,
		diffRatio: rounded(ratio),
		similarityScore,
		alphaChannelIntact: actual.transparent || !reference.transparent,
		hotspots,
		summary: `${similarityScore} of 100 alike, ${diffPixels} of ${totalPixels} pixels differ${dimensionsMatch ? "" : "; the sizes differ, only the common part was compared"}${hotspots.length > 0 ? `; ${hotspots.length} regions to look at` : ""}`,
	};
}

// oxlint-disable-next-line no-control-regex
const escapes = /\u001b(?:\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[P_^X][\s\S]*?\u001b\\|\[[0-?]*[ -/]*[@-~]|[ -/]*[0-~])|\u009b[0-?]*[ -/]*[@-~]/g;
export const plain = (text) => text.replace(escapes, "");
const none = /[\p{Mn}\p{Me}\p{Cc}\p{Cf}\u1160-\u11ff]/u;
const wide = /[\u1100-\u115f\u2329\u232a\u2e80-\u303e\u3041-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1b000}-\u{1b16f}\u{1f200}-\u{1f2ff}\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1faff}\u{20000}-\u{3fffd}]|\p{Emoji_Presentation}/u;
/** Columns a character takes in a terminal. */
export const charWidth = (char) => (none.test(char) ? 0 : wide.test(char) ? 2 : 1);

export function tuiCheck(text, expectedColumns) {
	const lines = text.split(/\r?\n/);
	if (lines.length > 1 && lines.at(-1) === "") lines.pop();
	const wideColumns = new Set();
	const frames = new Set();
	const lineWidths = lines.map((line) => {
		const visible = plain(line);
		let column = 0;
		for (const char of visible) {
			const width = charWidth(char);
			if (width === 2 && wideColumns.size < wideColumnLimit) wideColumns.add(column);
			column += width;
		}
		if (/[\u2500-\u257f]/.test(visible)) frames.add(column);
		return column;
	});
	const maxWidth = lineWidths.reduce((most, width) => Math.max(most, width), 0);
	const overflowLines = lineWidths.flatMap((width, index) => (width > expectedColumns ? [{ line: index + 1, width }] : []));
	const borderMisaligned = frames.size > 1;
	return {
		command: "tui-check",
		expectedColumns,
		lineCount: lines.length,
		lineWidths,
		maxWidth,
		overflowLines,
		borderMisaligned,
		wideCharColumns: [...wideColumns].sort((a, b) => a - b),
		hasAnsi: plain(text) !== text,
		summary: `${lines.length} lines, widest ${maxWidth} of ${expectedColumns} columns${overflowLines.length > 0 ? `; ${overflowLines.length} lines are too wide` : ""}${borderMisaligned ? "; lines with borders end at different columns" : ""}`,
	};
}

function run([command, ...rest]) {
	if (command === "image-diff") {
		if (rest.length !== 2) throw new UsageError("usage: image-diff <reference.png> <actual.png>");
		const [reference, actual] = rest.map((path) => {
			try {
				return readPng(readFileSync(path));
			} catch (error) {
				throw new UsageError(`${path}: ${error.message}`);
			}
		});
		return imageDiff(reference, actual);
	}
	if (command === "tui-check") {
		const flag = rest.findIndex((arg) => arg === "--cols" || arg.startsWith("--cols="));
		let columns = 80;
		if (flag >= 0) {
			const [option] = rest.splice(flag, 1);
			columns = Number(option.includes("=") ? option.slice("--cols=".length) : rest.splice(flag, 1)[0]);
			if (!Number.isInteger(columns) || columns < 1) throw new UsageError("--cols needs a whole number above 0");
		}
		if (rest.length !== 1) throw new UsageError("usage: tui-check <terminal.txt> [--cols N]");
		return tuiCheck(readFileSync(rest[0], "utf8"), columns);
	}
	throw new UsageError("usage: visual-qa.mjs image-diff <reference.png> <actual.png> | tui-check <terminal.txt> [--cols N]");
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	try {
		console.log(JSON.stringify(run(process.argv.slice(2)), null, 2));
	} catch (error) {
		console.error(`visual-qa: ${error.message}`);
		process.exitCode = 1;
	}
}
