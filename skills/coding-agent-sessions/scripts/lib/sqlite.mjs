// Reading the SQLite stores of other products with the database module of node. Nothing is written, not even beside
// them: a store in WAL mode gets a -shm and a -wal file from any plain open, also from a read-only one, and keeps them.
import { closeSync, constants, copyFileSync, existsSync, mkdtempSync, openSync, readSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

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

const sizeOf = (path) => (existsSync(path) ? statSync(path).size : 0);
/** The header of a database says at byte 18 whether it is in WAL mode. */
function inWalMode(path) {
	const file = openSync(path, "r");
	try {
		const head = Buffer.alloc(20);
		return readSync(file, head, 0, 20, 0) === 20 && head[18] === 2;
	} finally {
		closeSync(file);
	}
}
/** Where to read a store from: itself when nothing would appear beside it, else unchanging, else a copy of its own. */
function source(path) {
	if (existsSync(`${path}-shm`) || !inWalMode(path)) return { target: path };
	if (sizeOf(`${path}-wal`) === 0) {
		// Everything is in the file itself. Opened as unchanging it needs no files for sharing.
		const target = pathToFileURL(path);
		target.search = "immutable=1";
		return { target };
	}
	// Its program was killed, and the last changes are only in the -wal: they are joined in a copy.
	const folder = mkdtempSync(join(tmpdir(), "numaru-sessions-"));
	try {
		for (const end of ["", "-wal"]) copyFileSync(path + end, join(folder, `store.db${end}`), constants.COPYFILE_FICLONE);
	} catch (error) {
		rmSync(folder, { recursive: true, force: true });
		throw error;
	}
	return { target: join(folder, "store.db"), folder };
}

/** Runs work with a query function on a store: rows as arrays of cells, undefined when a query fails. The whole is undefined when the store cannot be opened. */
export async function reading(path, work) {
	const sqlite = await load();
	if (!sqlite) return undefined;
	let from;
	let db;
	try {
		from = source(path);
		db = new sqlite.DatabaseSync(from.target, { readOnly: true, timeout: 3000 });
		db.exec("PRAGMA query_only = 1");
		return work((sql, ...params) => {
			try {
				const statement = db.prepare(sql);
				statement.setReturnArrays?.(true);
				return statement.all(...params).map((row) => (Array.isArray(row) ? row : Object.values(row)));
			} catch {
				return undefined;
			}
		});
	} catch {
		return undefined;
	} finally {
		try {
			db?.close();
		} catch {
			// already closed
		}
		if (from?.folder) rmSync(from.folder, { recursive: true, force: true });
	}
}
/** The rows of a single query. */
export const rows = (path, sql, ...params) => reading(path, (query) => query(sql, ...params));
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
