#!/usr/bin/env node
// Runs a terminal program in a real pty, types into it, and keeps what its screen shows at the end:
// terminal.ansi (all it printed), terminal.txt (the screen as text), terminal.html (the screen with colors), metadata.json.
//   node terminal.mjs --out <folder> [--cols 80] [--rows 24] [--input "text or {Enter}"]... [--wait <text>]... -- <command> [args]
//   node terminal.mjs --out <folder> [--cols 80] [--rows 24] --from-file <capture.ansi>
// --input and --wait are carried out in the order they are written.
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { charWidth, UsageError } from "./visual-qa.mjs";

const keys = { Enter: "\r", Tab: "\t", Escape: "\x1b", Space: " ", Backspace: "\x7f", ArrowUp: "\x1b[A", ArrowDown: "\x1b[B", ArrowRight: "\x1b[C", ArrowLeft: "\x1b[D", Home: "\x1b[H", End: "\x1b[F", PageUp: "\x1b[5~", PageDown: "\x1b[6~", Delete: "\x1b[3~" };
/** `{Enter}` and `{Ctrl+C}` become keys; everything else is typed as it stands. */
export const typed = (text) => text.replace(/\{(?:Ctrl\+([A-Za-z])|(\w+))\}/g, (all, control, name) => (control ? String.fromCharCode(control.toUpperCase().charCodeAt(0) - 64) : (keys[name] ?? all)));

const driver = String.raw`
import fcntl, json, os, pty, select, signal, struct, sys, termios, time
spec = json.load(sys.stdin)
pid, fd = pty.fork()
if pid == 0:
    time.sleep(0.1)
    env = dict(os.environ, TERM="xterm-256color", COLORTERM="truecolor", COLUMNS=str(spec["cols"]), LINES=str(spec["rows"]))
    try: os.execvpe(spec["argv"][0], spec["argv"], env)
    except OSError as error:
        os.write(2, str(error).encode()); os._exit(127)
fcntl.ioctl(fd, termios.TIOCSWINSZ, struct.pack("HHHH", spec["rows"], spec["cols"], 0, 0))
seen, mark, missing, open_ = b"", 0, None, True
def read(seconds):
    global seen, open_
    if not open_: return False
    if not select.select([fd], [], [], seconds)[0]: return False
    try: data = os.read(fd, 65536)
    except OSError: data = b""
    if not data: open_ = False; return False
    if b"\x1b[6n" in data: os.write(fd, b"\x1b[1;1R")
    if b"\x1b[c" in data: os.write(fd, b"\x1b[?62;22c")
    seen += data
    return True
def quiet(limit=5.0):
    end = time.time() + limit
    while open_ and time.time() < end and read(0.6): pass
quiet()
for kind, text in spec["steps"]:
    if kind == "wait":
        end = time.time() + spec["timeout"]
        while text.encode() not in seen[mark:]:
            if not open_ or time.time() > end: missing = text; break
            read(0.2)
        if missing: break
        quiet(1.5)
    elif open_:
        mark = len(seen)
        os.write(fd, text.encode())
        quiet()
code = None
running = open_
if running:
    for sig in (signal.SIGTERM, signal.SIGKILL):
        try: os.killpg(pid, sig)
        except OSError: pass
        time.sleep(0.2)
# On macOS a process cannot end while its terminal holds output nobody has read.
os.close(fd)
_, status = os.waitpid(pid, 0)
if not running: code = os.waitstatus_to_exitcode(status)
sys.stdout.write(json.dumps({"output": seen.decode("utf8", "replace"), "missing": missing, "exitCode": code}))
`;

const lineDrawing = Object.fromEntries([..."jklmnqtuvwx"].map((char, index) => [char, "┘┐┌└┼─├┤┴┬│"[index]]));
const blank = { char: " ", width: 1, style: "" };

/** Plays the output of a program on a screen of the given size and returns what is to be seen. */
export function play(output, cols, rows) {
	const emptyRow = () => Array.from({ length: cols }, () => blank);
	const emptyScreen = () => Array.from({ length: rows }, emptyRow);
	let screen = emptyScreen();
	let normal;
	let [x, y, top, bottom] = [0, 0, 0, rows - 1];
	let saved = [0, 0];
	let look = {};
	let style = "";
	let drawing = false;
	let last = " ";
	const wrapped = new Set();
	const clamp = (value, most) => Math.max(0, Math.min(most, value));
	const scroll = (count, from = top) => {
		for (let i = 0; i < Math.min(Math.abs(count), rows); i++) {
			if (count > 0) screen.splice(bottom, 0, emptyRow(), ...screen.splice(from, 1).slice(1));
			else {
				screen.splice(bottom, 1);
				screen.splice(from, 0, emptyRow());
			}
		}
	};
	const down = () => {
		if (y === bottom) scroll(1);
		else y = Math.min(rows - 1, y + 1);
	};
	const set = (row, column, cell) => {
		const line = screen[row];
		// Half of a wide character that is written over disappears as a whole.
		if (line[column].width === 0 && column > 0) line[column - 1] = blank;
		if (line[column].width === 2 && column + 1 < cols) line[column + 1] = blank;
		line[column] = cell;
	};
	const put = (raw) => {
		const char = drawing ? (lineDrawing[raw] ?? raw) : raw;
		const width = charWidth(char);
		if (width === 0) {
			const at = x > 0 && screen[y][x - 1].width === 0 ? x - 2 : x - 1;
			if (at >= 0) screen[y][at] = { ...screen[y][at], char: screen[y][at].char + char };
			return;
		}
		if (x + width > cols) {
			wrapped.add(y + 1);
			x = 0;
			down();
		}
		set(y, x, { char, width, style });
		if (width === 2 && x + 1 < cols) set(y, x + 1, { char: "", width: 0, style });
		screen[y][x] = { char, width, style };
		x += width;
		last = raw;
	};
	const erase = (row, from, to) => {
		for (let column = from; column < to; column++) set(row, column, { ...blank, style: look.background ? `background:${look.background}` : "" });
	};
	const color = (list) => {
		const kind = list.shift();
		if (kind === 5) return indexed(list.shift());
		if (kind === 2) return `rgb(${list.splice(0, 3).map((part) => clamp(part ?? 0, 255)).join(",")})`;
		return undefined;
	};
	const sgr = (text) => {
		// "38:2::r:g:b" has an empty field that "38;2;r;g;b" has not.
		const list = text.replace(/([34]8):2:\d*:(\d+:\d+:\d+)/g, "$1:2:$2").replace(/4:(\d)/g, (_all, form) => (form === "0" ? "24" : "4")).split(/[;:]/).map(Number);
		while (list.length > 0) {
			const code = list.shift();
			if (code === 0) look = {};
			else if (code === 1) look.bold = true;
			else if (code === 2) look.dim = true;
			else if (code === 3) look.italic = true;
			else if (code === 4) look.underline = true;
			else if (code === 7) look.inverse = true;
			else if (code === 9) look.strike = true;
			else if (code === 22) look.bold = look.dim = false;
			else if (code === 23) look.italic = false;
			else if (code === 24) look.underline = false;
			else if (code === 27) look.inverse = false;
			else if (code === 29) look.strike = false;
			else if (code === 38) look.color = color(list);
			else if (code === 39) look.color = undefined;
			else if (code === 48) look.background = color(list);
			else if (code === 49) look.background = undefined;
			else if (code >= 30 && code < 38) look.color = indexed(code - 30);
			else if (code >= 40 && code < 48) look.background = indexed(code - 40);
			else if (code >= 90 && code < 98) look.color = indexed(code - 82);
			else if (code >= 100 && code < 108) look.background = indexed(code - 92);
		}
		const [front, back] = look.inverse ? [look.background ?? "#0c0c0c", look.color ?? "#cccccc"] : [look.color, look.background];
		const lines = [look.underline && "underline", look.strike && "line-through"].filter(Boolean).join(" ");
		style = [front && `color:${front}`, back && `background:${back}`, look.bold && "font-weight:bold", look.dim && "opacity:.6", look.italic && "font-style:italic", lines && `text-decoration:${lines}`].filter(Boolean).join(";");
	};
	const control = (marker, text, final) => {
		const numbers = text.split(";").map((part) => (part === "" ? undefined : Number.parseInt(part, 10)));
		const count = Math.max(1, numbers[0] ?? 1);
		if (marker === "?") {
			if (final !== "h" && final !== "l") return;
			if (numbers.some((mode) => mode === 1049 || mode === 47 || mode === 1047)) {
				if (final === "h" && !normal) {
					normal = { screen, x, y };
					screen = emptyScreen();
				} else if (final === "l" && normal) {
					({ screen, x, y } = normal);
					normal = undefined;
				}
			}
			return;
		}
		if (marker) return;
		x = Math.min(x, cols - 1);
		switch (final) {
			case "A": y = clamp(y - count, rows - 1); break;
			case "B": case "e": y = clamp(y + count, rows - 1); break;
			case "C": case "a": x = clamp(x + count, cols - 1); break;
			case "D": x = clamp(x - count, cols - 1); break;
			case "E": [x, y] = [0, clamp(y + count, rows - 1)]; break;
			case "F": [x, y] = [0, clamp(y - count, rows - 1)]; break;
			case "G": case "`": x = clamp(count - 1, cols - 1); break;
			case "d": y = clamp(count - 1, rows - 1); break;
			case "H": case "f": [y, x] = [clamp((numbers[0] || 1) - 1, rows - 1), clamp((numbers[1] || 1) - 1, cols - 1)]; break;
			case "J": {
				const mode = numbers[0] ?? 0;
				if (mode === 0) erase(y, x, cols);
				if (mode === 1) erase(y, 0, x + 1);
				for (let row = 0; row < rows; row++) if (mode >= 2 || (mode === 0 && row > y) || (mode === 1 && row < y)) erase(row, 0, cols);
				break;
			}
			case "K": erase(y, (numbers[0] ?? 0) === 0 ? x : 0, numbers[0] === 1 ? x + 1 : cols); break;
			case "X": erase(y, x, Math.min(cols, x + count)); break;
			case "P": screen[y].splice(x, Math.min(count, cols - x)); while (screen[y].length < cols) screen[y].push(blank); break;
			case "@": screen[y].splice(x, 0, ...Array.from({ length: Math.min(count, cols) }, () => blank)); screen[y].length = cols; break;
			case "L": if (y >= top && y <= bottom) scroll(-count, y); break;
			case "M": if (y >= top && y <= bottom) scroll(count, y); break;
			case "S": scroll(count); break;
			case "T": scroll(-count); break;
			case "b": for (let i = 0; i < Math.min(count, cols * rows); i++) put(last); break;
			case "r": [top, bottom, x, y] = [clamp((numbers[0] || 1) - 1, rows - 1), clamp((numbers[1] || rows) - 1, rows - 1), 0, 0]; if (top >= bottom) [top, bottom] = [0, rows - 1]; break;
			case "s": saved = [x, y]; break;
			case "u": [x, y] = saved; break;
			case "m": sgr(text); break;
		}
	};
	// oxlint-disable-next-line no-control-regex
	const token = /\x1b\[([<=>?]?)([\d;:]*)[ -/]*([@-~])|\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b[P_^X][\s\S]*?\x1b\\|\x1b([()])(.)|\x1b([ -/]*[0-~])|([\s\S])/gu;
	for (const [, marker, text, final, charset, table, escape, char] of output.matchAll(token)) {
		if (final) control(marker, text, final);
		else if (charset) drawing = charset === "(" ? table === "0" : drawing;
		else if (escape === "7") saved = [x, y];
		else if (escape === "8") [x, y] = saved;
		else if (escape === "D") down();
		else if (escape === "E") [x] = [0, down()];
		else if (escape === "M") y === top ? scroll(-1) : (y = Math.max(0, y - 1));
		else if (escape === "c") [screen, normal, x, y, top, bottom, look, style, drawing] = [emptyScreen(), undefined, 0, 0, 0, rows - 1, {}, "", false];
		else if (char === "\n" || char === "\v" || char === "\f") down();
		else if (char === "\r") x = 0;
		else if (char === "\b") x = Math.max(0, Math.min(x, cols) - 1);
		else if (char === "\t") x = Math.min(cols - 1, (Math.floor(x / 8) + 1) * 8);
		else if (char !== undefined && (char >= " " || char.length > 1)) put(char);
	}
	return { screen, wrappedRows: [...wrapped].sort((a, b) => a - b), text: `${screen.map((line) => line.map((cell) => cell.char).join("").trimEnd()).join("\n").trimEnd()}\n` };
}

const basic = "#0c0c0c #c50f1f #13a10e #c19c00 #3b78ff #881798 #3a96dd #cccccc #767676 #e74856 #16c60c #f9f1a5 #6a9fff #b4009e #61d6d6 #f2f2f2".split(" ");
function indexed(index = 0) {
	if (index < 16) return basic[index];
	if (index > 231) return `rgb(${Array(3).fill(8 + (index - 232) * 10).join(",")})`;
	const level = (part) => (part === 0 ? 0 : 55 + part * 40);
	const value = index - 16;
	return `rgb(${[Math.floor(value / 36), Math.floor(value / 6) % 6, value % 6].map(level).join(",")})`;
}

/** Every character sits in a box of its own width, so a font cannot move a column. */
export function page(screen) {
	const escape = (text) => text.replace(/[&<>"]/g, (char) => `&#${char.charCodeAt(0)};`);
	const cell = ({ char, width, style }) => (width === 0 ? "" : `<b class="w${width}"${style ? ` style="${style}"` : ""}>${escape(char)}</b>`);
	return `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:12px;width:max-content;background:#0c0c0c;color:#ccc;font:15px/19px Menlo,Consolas,"DejaVu Sans Mono","Noto Sans Mono CJK KR",monospace}div{display:flex;height:19px}b{font-weight:inherit;overflow:hidden;white-space:pre;height:19px;text-align:center}.w1{width:9px}.w2{width:18px}</style>${screen.map((line) => `<div>${line.map(cell).join("")}</div>`).join("\n")}\n`;
}

function options(argv) {
	const found = { cols: 80, rows: 24, timeout: 20, steps: [], argv: [] };
	for (let index = 0; index < argv.length; index++) {
		const flag = argv[index];
		if (flag === "--") {
			found.argv = argv.slice(index + 1);
			break;
		}
		const value = argv[++index];
		if (value === undefined) throw new UsageError(`${flag} needs a value`);
		if (flag === "--input") found.steps.push(["type", typed(value)]);
		else if (flag === "--wait") found.steps.push(["wait", value]);
		else if (flag === "--out") found.out = value;
		else if (flag === "--from-file") found.file = value;
		else if (["--cols", "--rows", "--timeout"].includes(flag)) {
			if (!/^[1-9]\d{0,2}$/.test(value)) throw new UsageError(`${flag} needs a whole number from 1 to 999`);
			found[flag.slice(2)] = Number(value);
		} else throw new UsageError(`unknown option ${flag}`);
	}
	if (!found.out || (found.file === undefined) === (found.argv.length === 0)) throw new UsageError("usage: terminal.mjs --out <folder> [--cols N] [--rows N] [--input <keys>]... [--wait <text>]... (-- <command> | --from-file <capture.ansi>)");
	return found;
}

function main() {
	const { out, file, ...spec } = options(process.argv.slice(2));
	let result = { output: "", missing: null, exitCode: null };
	if (file !== undefined) result.output = readFileSync(file, "utf8");
	else {
		const budget = (spec.steps.length + 1) * (spec.timeout + 7) * 1000;
		const run = spawnSync("python3", ["-c", driver], { input: JSON.stringify(spec), encoding: "utf8", maxBuffer: 256 * 1024 * 1024, timeout: budget });
		if (run.error?.code === "ENOENT") throw new Error("python3 is needed to open a terminal; record the output yourself and use --from-file");
		if (run.status !== 0) throw new Error(`the terminal could not be opened: ${run.error?.message ?? run.stderr.slice(-500)}`);
		result = JSON.parse(run.stdout);
	}
	const { screen, text, wrappedRows } = play(result.output, spec.cols, spec.rows);
	mkdirSync(out, { recursive: true });
	const metadata = { command: spec.argv, cols: spec.cols, rows: spec.rows, at: new Date().toISOString(), exitCode: result.exitCode, missing: result.missing, wrappedRows };
	const files = { "terminal.ansi": result.output, "terminal.txt": text, "terminal.html": page(screen), "metadata.json": `${JSON.stringify(metadata, null, 2)}\n` };
	for (const [name, content] of Object.entries(files)) writeFileSync(join(out, name), content);
	console.log(JSON.stringify({ ...metadata, files: Object.keys(files).map((name) => join(out, name)) }, null, 2));
	if (result.missing !== null) throw new Error(`the text ${JSON.stringify(result.missing)} did not appear; terminal.txt shows what did`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) {
	try {
		main();
	} catch (error) {
		console.error(`terminal: ${error.message}`);
		process.exitCode = 1;
	}
}
