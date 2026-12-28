// Reading SQLite stores with the database module of node. Nothing is ever written.
const warn = process.emitWarning;
let module;
async function load() {
	if (module !== undefined) return module;
	// node:sqlite announces itself as experimental on stderr; that line would break the JSON contract of the finder.
	process.emitWarning = (warning, ...rest) => (String(warning).includes("SQLite") ? undefined : warn.call(process, warning, ...rest));
	try {
		module = await import("node:sqlite");
	} catch {
		module = null;
	} finally {
		process.emitWarning = warn;
	}
	return module;
}

/** Rows of a query as arrays of cells, or undefined when the database or the query fails. */
export async function rows(path, sql, ...params) {
	const sqlite = await load();
	if (!sqlite) return undefined;
	let db;
	try {
		db = new sqlite.DatabaseSync(path, { readOnly: true, timeout: 3000 });
		const statement = db.prepare(sql);
		statement.setReturnArrays?.(true);
		const found = statement.all(...params);
		return found.map((row) => (Array.isArray(row) ? row : Object.values(row)));
	} catch {
		return undefined;
	} finally {
		try {
			db?.close();
		} catch {
			// already closed
		}
	}
}
export const cell = (row, index) => (index < row.length ? row[index] : undefined);
export const cellText = (row, index) => (typeof cell(row, index) === "string" ? cell(row, index) : undefined);
export const cellNumber = (row, index) => {
	const value = cell(row, index);
	if (typeof value === "bigint") return Number(value);
	return typeof value === "number" && Number.isFinite(value) ? value : undefined;
};
export const cellInt = (row, index) => {
	const value = cellNumber(row, index);
	return Number.isInteger(value) ? value : undefined;
};
export const cellBytes = (row, index) => (cell(row, index) instanceof Uint8Array ? cell(row, index) : undefined);
export function bytesText(value) {
	if (!value) return undefined;
	try {
		return new TextDecoder("utf-8", { fatal: true }).decode(value);
	} catch {
		return undefined;
	}
}
