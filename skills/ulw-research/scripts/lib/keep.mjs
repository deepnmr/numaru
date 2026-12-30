// A source as it was when it was read: the bytes, their sha256, the time, and the text a reader sees. Everything later is
// held against this copy, never against the page as it is by then.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { isAbsolute, join, relative, resolve } from "node:path";
import { injectionRisk, maskUrl } from "../../../ultimate-browsing/scripts/safety.mjs";
import { looksLikePage, probe } from "./conversion.mjs";
import { cells, pageText, tidy } from "./page.mjs";

const PAGE_SECONDS = 30;
const LARGEST = 64 * 1024 * 1024;
export const sha256 = (bytes) => createHash("sha256").update(bytes).digest("hex");
export const isAddress = (target) => /^https?:\/\//i.test(target);
/** A fault of the material, not of the call: exit code 1. */
export class Refused extends Error {}

function decoded(raw, charset) {
	const mark = raw[0] === 0xff && raw[1] === 0xfe ? "utf-16le" : raw[0] === 0xfe && raw[1] === 0xff ? "utf-16be" : undefined;
	const named = mark ?? charset ?? /<meta[^>]{0,200}charset\s*=\s*["']?([\w-]+)/i.exec(raw.subarray(0, 4096).toString("latin1"))?.[1];
	if (named && !/^utf-?8$/i.test(named))
		try {
			return new TextDecoder(named).decode(raw);
		} catch {
			throw new Refused(`the character set ${named} is unknown`);
		}
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(raw);
	} catch {
		return new TextDecoder("windows-1252").decode(raw);
	}
}

function textOf(raw, { name, type = "", charset }) {
	const start = raw.subarray(0, 1024).toString("latin1");
	const wide = raw[0] === 0xff || raw[0] === 0xfe;
	if (start.startsWith("%PDF") || /pdf|^image\/|^audio\/|^video\/|zip|octet-stream/i.test(type) || (!wide && start.includes("\0")))
		throw new Refused(`${name} is no text. Save the file, take its text out (a PDF: pdftotext -layout in.pdf out.txt) and keep both: keep <task folder> <file> --text out.txt`);
	const text = decoded(raw, charset);
	if (/html|xml/i.test(type) || /\.x?html?$/i.test(name) || /^\s*(?:\u00ef\u00bb\u00bf)?<(?:!doctype|html|\?xml|head|body)/i.test(start)) return pageText(text);
	return tidy(/\.(?:csv|tsv|json)$/i.test(name) || /csv|json/i.test(type) ? cells(text) : text);
}

async function fetched(address) {
	let response;
	let raw;
	try {
		response = await fetch(address, { signal: AbortSignal.timeout(PAGE_SECONDS * 1000) });
		raw = Buffer.from(await response.arrayBuffer());
	} catch (error) {
		throw new Refused(`${maskUrl(address)}: ${error.name === "TimeoutError" ? `no answer within ${PAGE_SECONDS} seconds` : (error.cause?.message ?? error.message)}`);
	}
	if (!response.ok) throw new Refused(`${maskUrl(address)} answered ${response.status}. If a browser can open it, save the page there and keep the file`);
	if (raw.length > LARGEST) throw new Refused(`${maskUrl(address)} is larger than ${LARGEST / 1024 / 1024} MB`);
	const type = response.headers.get("content-type") ?? "";
	return { raw, type, charset: /charset\s*=\s*"?([\w-]+)/i.exec(type)?.[1] };
}

const inProject = (path) => {
	const near = relative(process.cwd(), resolve(path));
	return near && !near.startsWith("..") && !isAbsolute(near) ? near : resolve(path);
};

/** `{ origin, raw, text, more }` of an address, a file (with the text taken out of it) or a command, which runs without a shell. */
export async function take({ target, text, command }) {
	if (command) {
		const done = spawnSync(command[0], command.slice(1), { maxBuffer: LARGEST });
		if (done.error) throw new Refused(`${command[0]}: ${done.error.message}`);
		const shown = textOf(done.stdout, { name: "output" });
		return { origin: `command: ${command.join(" ")}`, raw: done.stdout, text: shown, more: { command, exit: done.status ?? done.signal, stderr_sha256: sha256(done.stderr) } };
	}
	const address = isAddress(target);
	const { raw, ...about } = address ? await fetched(target) : { raw: readFileSync(target) };
	const name = address ? new URL(target).pathname : target;
	const shown = text ? tidy(readFileSync(text, "utf8")) : textOf(raw, { name, ...about });
	// Whoever made the text, this program or a converter of the user, its numbers are held against the page.
	const page = /html|xml/i.test(about.type ?? "") || looksLikePage(raw, name);
	return { origin: address ? maskUrl(target) : inProject(target), raw, text: shown, more: text ? { text_from: inProject(text) } : {}, ...(page ? { conversion: probe(decoded(raw, about.charset), shown) } : {}) };
}

export function timestamp(value) {
	const match = /^(\d{4}-\d\d-\d\d)T(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.exec(value);
	return typeof value === "string" && !!match && Number.isFinite(Date.parse(value)) && new Date(match[1]).toISOString().startsWith(match[1]);
}
const folder = (task, id) => join(task, "sources", id);
/** Every kept source with its text. One whose files are no longer what was kept has `changed`. */
export function sourcesOf(task) {
	const all = join(task, "sources");
	const ids = existsSync(all) ? readdirSync(all).filter((name) => /^S\d+$/.test(name)) : [];
	return ids
		.sort((a, b) => a.slice(1) - b.slice(1))
		.map((id) => {
			const read = (name) => readFileSync(join(all, id, name));
			let meta;
			try {
				meta = JSON.parse(read("meta.json").toString("utf8"));
				const text = read("text.txt");
				const changed = !timestamp(meta?.observed_at) || typeof meta.origin !== "string" || sha256(read("raw.bin")) !== meta.sha256 || sha256(text) !== meta.text_sha256;
				return { ...meta, observed_at: timestamp(meta?.observed_at) ? meta.observed_at : "", id, text: text.toString("utf8"), changed };
			} catch (error) {
				if (!(error instanceof SyntaxError) && !error.code) throw error;
				return { id, origin: meta?.origin ?? id, text: "", observed_at: "", changed: true, error: error.message };
			}
		});
}

/** Writes a source under the next free number. The same bytes from the same place keep their number; other bytes need `replace`. */
export function keep(task, { origin, raw, text, more, conversion }, { replace = false, now = new Date(), observedAt = now.toISOString() } = {}) {
	if (!timestamp(observedAt)) throw new Refused("--observed-at requires an ISO timestamp with time zone");
	if (!text) throw new Refused(`${origin} has no text to read. A page that is drawn by a program needs a browser: save what it shows and keep that file`);
	const known = sourcesOf(task);
	const before = known.find((source) => source.origin === origin);
	const [hash, textHash] = [sha256(raw), sha256(text)];
	if (!replace && before && before.sha256 === hash && before.text_sha256 === textHash && !before.changed) return { ...before, kept: "already kept" };
	if (before && !replace) throw new Refused(`${before.id} holds another state of ${origin}, kept ${before.observed_at}. Take the new one with --replace; the report is then checked against it`);
	const id = before?.id ?? `S${Math.max(0, ...known.map((source) => Number(source.id.slice(1)))) + 1}`;
	const { risk, signals } = injectionRisk(text);
	const meta = { origin, observed_at: observedAt, sha256: hash, text_sha256: textHash, ...more, prompt_injection_risk: risk, ...(risk === "none" ? {} : { prompt_injection_signals: signals }) };
	const fresh = `${folder(task, id)}.new`;
	rmSync(fresh, { recursive: true, force: true });
	mkdirSync(fresh, { recursive: true });
	writeFileSync(join(fresh, "raw.bin"), raw);
	writeFileSync(join(fresh, "text.txt"), text);
	writeFileSync(join(fresh, "meta.json"), `${JSON.stringify(meta, null, 2)}\n`);
	if (conversion) writeFileSync(join(fresh, "conversion.json"), `${JSON.stringify({ record_kind: "source_conversion", ...conversion }, null, 2)}\n`);
	rmSync(folder(task, id), { recursive: true, force: true });
	renameSync(fresh, folder(task, id));
	return { ...meta, id, text, kept: before ? "replaced" : "new", ...(conversion ? { altered: conversion.altered } : {}) };
}
