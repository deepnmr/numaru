import { defect } from "./codes.mjs";
import { keep, Refused, sourcesOf, take, timestamp } from "./keep.mjs";

export function windowFault(window, operands, ledger, seen = new Set()) {
	if (!window) return;
	const { start, end } = window;
	if (!timestamp(start) || !timestamp(end) || Date.parse(start) > Date.parse(end)) return defect("snapshot_mismatch", "Supply an ordered ISO --window-start and --window-end");
	for (const row of operands) {
		if (!row || seen.has(row.fact_id)) continue;
		seen.add(row.fact_id);
		if (row.kind === "derived") {
			const fault = windowFault(window, row.derived_from.map((id) => ledger.rows.find((one) => one.fact_id === id)), ledger, seen);
			if (fault) return fault;
			continue;
		}
		if (!timestamp(row.observed_at)) return defect("operand_timestamp_missing", row.fact_id);
		const time = Date.parse(row.observed_at);
		if (time < Date.parse(start) || time > Date.parse(end)) return defect("snapshot_mismatch", `${row.fact_id} observed ${row.observed_at} outside ${start} to ${end}`);
	}
}

// Never infer a new value from the capture. Move only the original complete sentence.
export async function refresh(task, ledger, { id, target, text, observedAt, sentences }) {
	const old = sourcesOf(task).find((source) => source.id === id);
	if (!old || old.changed) throw new Refused(`snapshot_hash_mismatch: restore ${id} before refresh`);
	const capture = await take({ target, text });
	if (capture.origin !== old.origin) throw new Refused(`Refresh ${id} from its original location: ${old.origin}`);
	const fresh = keep(task, capture, { replace: true, observedAt });
	const candidates = sentences(fresh.text);
	const event = { op: "refresh", id, from: old.sha256, to: fresh.sha256, moved: [], unresolved: [] };
	for (const row of ledger.rows) {
		if (row.source_id !== id || row.status !== "active") continue;
		const matches = candidates.filter((one) => one.text === row.quote);
		const [hit] = matches;
		if (matches.length !== 1 || fresh.altered?.some((item) => item.line === hit.line)) {
			event.unresolved.push(row.fact_id);
			continue;
		}
		const before = row.locator;
		const shift = hit.start - before.start;
		const locator = { ...before, line: hit.line, start: hit.start, end: hit.end };
		if (row.kind === "measured") {
			locator.value_start += shift;
			locator.value_end += shift;
			if (fresh.text.slice(locator.value_start, locator.value_end) !== row.raw) {
				event.unresolved.push(row.fact_id);
				continue;
			}
		}
		const move = { id: row.fact_id, before, locator, old_byte: before.byte_start ?? Buffer.byteLength(old.text.slice(0, before.start)), new_byte: Buffer.byteLength(fresh.text.slice(0, hit.start)) };
		event.moved.push(move);
		row.relocated = shift || move.old_byte !== move.new_byte ? `${move.old_byte} -> ${move.new_byte}` : undefined;
		Object.assign(row, { locator, observed_at: fresh.observed_at, snapshot_sha256: fresh.sha256, text_sha256: fresh.text_sha256 });
	}
	return event;
}
