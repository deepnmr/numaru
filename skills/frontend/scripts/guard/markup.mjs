// Reads HTML, JSX and single-file components: elements with their attributes, the text people see, styles, and strings
// that hold class names. Positions count from the beginning of the file.

const RAW = new Set(["script", "style", "textarea"]);
const UNSEEN = new Set([...RAW, "pre", "code", "noscript"]);
const EMPTY = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const BEFORE_VALUE = new Set(["return", "yield", "default", "await", "case", "typeof", "in", "of", "else", "do"]);
const STYLE_TAG = /(?:\bstyled(?:\.\w+|\([^()]*\))(?:\.attrs\([^()]*\))?|\b(?:css|createGlobalStyle|injectGlobal|keyframes)|<style[^<>]*>\s*\{)\s*$/;
// Each dead end is read twice. More of them than this and the file is not what its name says.
const DEAD_ENDS = 200;
const DEEPEST = 400;

export function readMarkup(source, kind) {
	const elements = [];
	const texts = [];
	const sheets = [];
	const strings = [];
	const jsx = kind === "jsx";
	let deadEnds = 0;
	let depth = 0;

	function deeper(read) {
		if (depth >= DEEPEST) return -1;
		depth++;
		const end = read();
		depth--;
		return end;
	}

	/** Tries to read something that may turn out to be something else. */
	function attempt(read) {
		if (deadEnds >= DEAD_ENDS) return -1;
		const sizes = [elements, texts, sheets, strings].map((list) => list.length);
		const end = read();
		if (end >= 0) return end;
		deadEnds++;
		[elements, texts, sheets, strings].forEach((list, index) => (list.length = sizes[index]));
		return -1;
	}

	/** Reads a part of the file that is written in another language. */
	function within(text, from, inner) {
		const found = readMarkup(text, inner);
		for (const [list, more] of [[elements, found.elements], [texts, found.texts], [sheets, found.sheets], [strings, found.strings]])
			for (const item of more) {
				item.at += from;
				for (const attribute of item.attributes ?? []) for (const part of [attribute, ...attribute.strings]) part.at += from;
				list.push(item);
			}
	}

	function literal(text, at, into) {
		if (/^\s*<[a-z][^>]*>/i.test(text)) within(text, at, "html");
		else into.push({ text, at });
	}

	function template(start, into) {
		let text = "";
		let at = start + 1;
		while (at < source.length && source[at] !== "`") {
			if (source[at] === "\\") text += source.slice(at, (at += 2));
			else if (source.startsWith("${", at)) {
				const end = deeper(() => code(at + 2, strings));
				if (end < 0) return source.length;
				text += source.slice(at, end + 1).replace(/[^\n]/g, " ");
				at = end + 1;
			} else text += source[at++];
		}
		if (STYLE_TAG.test(source.slice(Math.max(0, start - 120), start))) sheets.push({ css: text, at: start + 1, bare: true });
		else literal(text, start + 1, into);
		return at + 1;
	}

	/** Reads program text up to the bracket that closes it. Returns its position, or -1 at the end of the file. */
	function code(from, into) {
		let brackets = 0;
		let value = true; // whether a value may begin here: only there `<` opens an element and `/` a pattern
		for (let at = from; at < source.length; ) {
			const char = source[at];
			const word = /[A-Za-z0-9_$]/.test(char) ? /[\w$]+/y : undefined;
			if (/\s/.test(char)) at++;
			else if (source.startsWith("//", at)) at = source.indexOf("\n", at) < 0 ? source.length : source.indexOf("\n", at);
			else if (source.startsWith("/*", at)) at = source.indexOf("*/", at) < 0 ? source.length : source.indexOf("*/", at) + 2;
			else if (word) {
				word.lastIndex = at;
				const [name] = word.exec(source);
				value = BEFORE_VALUE.has(name);
				at += name.length;
			} else if (char === '"' || char === "'") {
				let end = at + 1;
				while (end < source.length && source[end] !== char && source[end] !== "\n") end += source[end] === "\\" ? 2 : 1;
				literal(source.slice(at + 1, end), at + 1, into);
				at = end + 1;
				value = false;
			} else if (char === "`") {
				at = template(at, into);
				value = false;
			} else if (char === "/" && value) {
				const pattern = /\/(?:[^/\\[\n]|\\.|\[(?:[^\]\\\n]|\\.)*\])+\/\w*/y;
				pattern.lastIndex = at;
				at += pattern.exec(source)?.[0].length ?? 1;
				value = false;
			} else if (char === "<" && value && kind !== "script" && /[A-Za-z>]/.test(source[at + 1] ?? "") && !/^<\w+(\s*,|\s+extends\b)/.test(source.slice(at, at + 80))) {
				const end = attempt(() => element(at, undefined));
				at = end < 0 ? at + 1 : end;
				value = end < 0;
			} else {
				if (char === "}" && brackets-- === 0) return at;
				if (char === "{") brackets++;
				value = !")]}.".includes(char);
				at++;
			}
		}
		return -1;
	}

	/** Reads the attributes after the name of a tag. Returns the position after `>`, or -1. */
	function attributes(from, owner) {
		let at = from;
		while (at < source.length) {
			const char = source[at];
			if (char === ">") return at + 1;
			owner.closed = char === "/";
			if (/[\s/]/.test(char)) at++;
			else if (char === "{") {
				const end = code(at + 1, strings);
				if (end < 0) return -1;
				at = end + 1;
			} else if (jsx && char === "<") at = source.indexOf(">", at) < 0 ? source.length : source.indexOf(">", at) + 1;
			else {
				const pattern = /[^\s=>/{}"'<]+|./sy;
				pattern.lastIndex = at;
				const name = pattern.exec(source)[0];
				at += name.length;
				const attribute = { name, at, text: undefined, code: false, strings: [] };
				const equals = /\s*=\s*/y;
				equals.lastIndex = at;
				const gap = equals.exec(source);
				if (gap) {
					at += gap[0].length;
					attribute.at = at;
					const quote = source[at];
					if (quote === '"' || quote === "'") {
						const end = source.indexOf(quote, at + 1);
						if (end < 0) return -1;
						attribute.text = source.slice(at + 1, end);
						attribute.at = at + 1;
						at = end + 1;
					} else if (quote === "{" && kind !== "html") {
						const end = code(at + 1, /^(class|style)/i.test(name) || /class(name)?$/i.test(name) ? attribute.strings : strings);
						if (end < 0) return -1;
						attribute.text = source.slice(at + 1, end);
						attribute.at = at + 1;
						attribute.code = true;
						at = end + 1;
					} else {
						const bare = /[^\s>]*/y;
						bare.lastIndex = at;
						attribute.text = bare.exec(source)[0];
						at += attribute.text.length;
					}
				}
				owner.attributes.push(attribute);
			}
		}
		return -1;
	}

	/** Reads one opening tag and says what is known about the element. */
	function open(at, parent) {
		const name = /^<([A-Za-z][\w.:-]*)?/.exec(source.slice(at, at + 200))[1] ?? "";
		const self = { name, tag: name.toLowerCase(), at, parent, attributes: [], closed: false, unseen: false };
		elements.push(self);
		const end = attributes(at + 1 + name.length, self);
		const holds = (pattern) => self.attributes.some((item) => pattern.test(item.name));
		const inert = kind === "html" && self.tag === "template" && !holds(/^(x-|v-|[:@#])/);
		self.hidden = parent?.hidden === true || self.attributes.some((item) => item.name === "hidden" && item.text?.trim() !== "false");
		self.unseen = self.hidden || inert || parent?.unseen === true || UNSEEN.has(self.tag);
		return { self, end };
	}

	const told = (from, to, owner) => {
		const text = source.slice(from, to);
		if (text.trim() && !owner?.unseen) texts.push({ text, at: from, element: owner });
	};

	/** Program text between braces inside markup. A single string in it is text like any other. */
	function braces(at, owner) {
		const start = /[#:/@]/.test(source[at + 1] ?? "") && !/^\{\/[/*]/.test(source.slice(at, at + 3)) ? at + 2 : at + 1;
		const inside = [];
		const count = elements.length;
		const end = code(start, inside);
		if (end < 0) return -1;
		for (const item of elements.slice(count)) item.parent ??= owner;
		const [only] = inside;
		if (inside.length === 1 && source.slice(start, end).trim().length === only.text.length + 2) told(only.at, only.at + only.text.length, owner);
		else strings.push(...inside);
		return end + 1;
	}

	/** One JSX element with everything in it. Returns the position after it, or -1 when it is none after all. */
	function element(from, parent) {
		const { self, end } = open(from, parent);
		if (end < 0 || self.closed) return end;
		let at = end;
		while (at < source.length) {
			const stop = /[<{]/g;
			stop.lastIndex = at;
			const next = stop.exec(source)?.index ?? source.length;
			told(at, next, self);
			if (next === source.length) return -1;
			if (source[next] === "{") at = braces(next, self);
			else if (source[next + 1] === "/") {
				const close = /^<\/\s*([\w.:-]*)\s*>/.exec(source.slice(next, next + 200));
				return close && close[1] === self.name ? next + close[0].length : -1;
			} else at = deeper(() => element(next, self));
			if (at < 0) return -1;
		}
		return -1;
	}

	/** A whole document, read the forgiving way of a browser. */
	function document() {
		const stack = [];
		let at = 0;
		const front = kind === "sfc" ? /^\s*---\n[\s\S]*?\n---/.exec(source)?.[0].length : undefined;
		if (front) {
			within(source.slice(0, front).replaceAll("---", "   "), 0, "script");
			at = front;
		}
		let from = at;
		while (at < source.length) {
			const stop = kind === "sfc" ? /[<{]/g : /</g;
			stop.lastIndex = at;
			const next = stop.exec(source)?.index;
			if (next === undefined) break;
			const rest = source.slice(next, next + 3);
			const tag = /^<\/?[A-Za-z]/.test(rest);
			if (rest[0] === "<" && !tag && !/^<[!?]/.test(rest)) {
				at = next + 1;
				continue;
			}
			if (rest[0] === "{") {
				const end = attempt(() => braces(next, stack.at(-1)));
				if (end >= 0) told(from, next, stack.at(-1));
				at = end < 0 ? next + 1 : end;
				if (end >= 0) from = at;
				continue;
			}
			told(from, next, stack.at(-1));
			if (!tag) {
				const close = source.startsWith("<!--", next) ? "-->" : ">";
				const end = source.indexOf(close, next);
				at = end < 0 ? source.length : end + close.length;
			} else if (rest[1] === "/") {
				const [, name] = /^<\/([\w.:-]*)/.exec(source.slice(next, next + 200));
				const level = stack.map((item) => item.tag).lastIndexOf(name.toLowerCase());
				if (level >= 0) stack.length = level;
				const end = source.indexOf(">", next);
				at = end < 0 ? source.length : end + 1;
			} else {
				const { self, end } = open(next, stack.at(-1));
				at = end < 0 ? source.length : end;
				if (end >= 0 && RAW.has(self.tag) && !self.closed) {
					const close = source.slice(end).search(new RegExp(`</${self.tag}\\s*>`, "i"));
					at = close < 0 ? source.length : end + close;
					if (self.tag === "style") sheets.push({ css: source.slice(end, at), at: end, bare: false });
					if (self.tag === "script") within(source.slice(end, at), end, "script");
				}
				if (!EMPTY.has(self.tag) && !self.closed) stack.push(self);
			}
			from = at;
		}
		told(from, source.length, stack.at(-1));
	}

	if (jsx || kind === "script") code(0, strings);
	else document();
	return { elements, texts, sheets, strings };
}
