// Numbers and dates in running text: "1,940", "12.5 %", "2.3 million", "2만 3,410", "3 March 2026", "2026-03-03".
// A number that can be read in two ways ("1.940") carries both values; two numbers agree if any of their values do.

const MONTHS = ["jan(?:uary|uar)?", "feb(?:ruary|ruar)?", "mar(?:ch)?|märz", "apr(?:il)?", "may|mai", "june?|juni", "july?|juli", "aug(?:ust)?", "sep(?:t(?:ember)?)?", "oct(?:ober)?|okt(?:ober)?", "nov(?:ember)?", "dec(?:ember)?|dez(?:ember)?"];
const MONTH = `(?:${MONTHS.join("|")})(?![\\p{L}\\d])\\.?`;
const month = (word) => MONTHS.findIndex((names) => new RegExp(`^(?:${names})\\.?$`, "i").test(word)) + 1;
const DAY = "(\\d{1,2})(?:st|nd|rd|th|\\.)?";
const FORMS = [
	[/(?<![\d.,/-])(\d{4})([-/.])(\d{1,2})\2(\d{1,2})(?![\d/-]|\.\d)/g, ([, y, , m, d]) => [[y, m, d]]],
	[/(?<![\d.,/-])(\d{4})-(0[1-9]|1[0-2])(?![\d/-]|\.\d)/g, ([, y, m]) => [[y, m]]],
	[/(?<!\d)(\d{4})\s?[년年]\s?(\d{1,2})\s?[월月](?:\s?(\d{1,2})\s?[일日])?/g, ([, y, m, d]) => [[y, m, d]]],
	[/(?<!\d)(\d{1,2})\s?[월月]\s?(\d{1,2})\s?[일日]/g, ([, m, d]) => [[undefined, m, d]]],
	[new RegExp(`(?<![\\d.,])(?:${DAY}\\s?(?:-|\u2013|to|and|bis|und)\\s?)?${DAY}\\s(?:of\\s)?(${MONTH})(?:,?\\s(\\d{4}))?(?!\\d)`, "giu"), ([, first, d, m, y]) => [first, d].filter(Boolean).map((day) => [y, month(m), day]), 3],
	[new RegExp(`(?<![\\p{L}\\d])(${MONTH})\\s${DAY}(?:\\s?[-\u2013]\\s?${DAY})?,?\\s(\\d{4})(?!\\d)`, "giu"), ([, m, d, last, y]) => [d, last].filter(Boolean).map((day) => [y, month(m), day]), 1],
	[new RegExp(`(?<![\\p{L}\\d])(${MONTH})\\s(\\d{4})(?!\\d)`, "giu"), ([, m, y]) => [[y, month(m)]], 1],
];

/** `{ dates: [{ text, at, y?, m?, d? }], rest }`; in `rest` the dates are blanked so that no other reading takes their digits. */
export function datesIn(text) {
	const dates = [];
	let rest = text;
	for (const [pattern, read, named] of FORMS)
		rest = rest.replace(pattern, (...found) => {
			const whole = found[0];
			const at = found.find((part, index) => index > 0 && typeof part === "number");
			// "may 14 homes" is no date: the pattern ignores case for the endings only.
			if (named && !/^\p{Lu}/u.test(found[named])) return whole;
			const days = read(found).map(([y, m, d]) => ({ text: whole, at, y: y && Number(y), m: m && Number(m), d: d && Number(d) }));
			if (days.some(({ m, d }) => !(m >= 1 && m <= 12) || (d !== undefined && !(d >= 1 && d <= 31)))) return whole;
			dates.push(...days);
			return " ".repeat(whole.length);
		});
	return { dates, rest };
}
export const sameDate = (said, known) => ["y", "m", "d"].every((part) => said[part] === undefined || said[part] === known[part]);

const WORDS = { __proto__: null, thousand: 1e3, tausend: 1e3, million: 1e6, millions: 1e6, mio: 1e6, "mio.": 1e6, millionen: 1e6, billion: 1e9, billions: 1e9, bn: 1e9, mrd: 1e9, "mrd.": 1e9, milliarden: 1e9, trillion: 1e12, trillions: 1e12, tn: 1e12 };
const HAN = { 십: 10, 백: 100, 천: 1e3, 만: 1e4, 억: 1e8, 조: 1e12, 千: 1e3, 万: 1e4, 萬: 1e4, 億: 1e8, 兆: 1e12 };
const SPACE = "\u00a0\u202f\u2009 ";
const DIGITS = `\\d{1,3}(?:([,.'\u2019${SPACE}])\\d{3})(?:\\1\\d{3})*(?:[.,]\\d+)?(?!\\d)|\\d+(?:[.,]\\d+)?`;
const NUMBER = new RegExp(`(?<![\\p{L}\\d_^]|[\\p{L}_]-|\\d[.,/:])(?:${DIGITS})(?![\\d_]|[.:/]\\d)`, "gu");
const SCALED = new RegExp(`(\\d[\\d,.]*)\\s?([십백천千]?[만억조万萬億兆]|[백천千])(?![\\p{Script=Han}])`, "gu");

const UNITS = {
	"%": ["%", "％", "percent", "per cent", "pct", "퍼센트", "프로(?!젝|그)", "Prozent"],
	points: ["pp", "%p", "%-points", "percentage points?", "percent points?", "퍼센트\\s?포인트", "%\\s?포인트", "포인트", "Prozentpunkten?"],
	EUR: ["€", "EUR", "euros?", "Euro", "유로"], USD: ["\\$", "US\\$", "USD", "dollars?", "달러"], GBP: ["£", "GBP"], KRW: ["₩", "KRW", "won", "원"], JPY: ["¥", "JPY", "yen", "엔", "円"],
	second: ["s", "secs?", "seconds?", "초", "Sekunden?"], minute: ["min", "mins", "minutes?", "분", "Minuten?"], hour: ["h", "hrs?", "hours?", "시간", "Stunden?"], day: ["days?", "일", "Tagen?", "Tage?"],
	week: ["weeks?", "주(?!택|민)", "Wochen?"], month: ["months?", "개월", "달", "Monaten?", "Monate?"], year: ["years?", "yrs?", "년", "Jahren?", "Jahre?"],
	mm: ["mm"], cm: ["cm"], m: ["m", "met(?:er|re)s?", "미터"], km: ["km", "kilomet(?:er|re)s?", "킬로미터"], mile: ["miles?", "mi"],
	mg: ["mg"], g: ["g", "grams?", "그램"], kg: ["kg", "kilograms?", "킬로그램"], tonne: ["t", "tonn?es?", "tons?", "톤"], ml: ["ml", "mL"], litre: ["l", "L", "lit(?:er|re)s?", "Litern?", "리터"], "m³": ["m³", "m\\^?3", "cubic met(?:er|re)s?"], "m²": ["m²", "m\\^?2", "square met(?:er|re)s?"],
	W: ["W", "watts?"], kW: ["kW"], MW: ["MW"], GW: ["GW"], kWh: ["kWh"], MWh: ["MWh"], GWh: ["GWh"], TWh: ["TWh"], KB: ["[kK]B"], MB: ["MB"], GB: ["GB"], TB: ["TB"], "°C": ["°C"], "°F": ["°F"],
};
const spelled = Object.entries(UNITS)
	.flatMap(([unit, names]) => names.map((name) => ({ unit, name })))
	.sort((a, b) => b.name.length - a.name.length)
	// A Latin word ends where its letters end; a Korean one takes its particle right behind it.
	.map(({ unit, name }) => ({ unit, after: new RegExp(`^${name}${/[a-z³²23]$|[?)]$/i.test(name) && !/[가-힣]/.test(name) ? "(?![\\p{L}\\d])" : ""}`, "u") }));
const BEFORE = [[/(?:US)?\$\s?$/, "USD"], [/€\s?$|\bEUR\s?$/, "EUR"], [/£\s?$|\bGBP\s?$/, "GBP"], [/₩\s?$|\bKRW\s?$/, "KRW"], [/¥\s?$|\bJPY\s?$/, "JPY"], [/\bUSD\s?$/, "USD"]];

/** Every `{ value, step }` the digits can stand for: "1,940" is 1940 or, written the German way, 1.940. `step` is one of the last digit. */
export function readings(digits) {
	const plain = digits.replace(new RegExp(`['\u2019${SPACE}]`, "g"), "");
	const marks = [...plain.matchAll(/[.,]/g)];
	const whole = { value: Number(plain.replace(/[.,]/g, "")), step: 1 };
	if (marks.length === 0) return [whole];
	const last = marks.at(-1);
	const tail = plain.slice(last.index + 1);
	const decimal = { value: Number(`${plain.slice(0, last.index).replace(/[.,]/g, "")}.${tail}`), step: 10 ** -tail.length };
	if (marks.length > 1) return marks.some((mark) => mark[0] !== last[0]) ? [decimal] : [whole];
	return /^[1-9]\d{0,2}[.,]\d{3}$/.test(plain) && plain === digits ? [whole, decimal] : [decimal];
}

/** The unit of the number between `start` and `end`, and how it is written: a sign before it, the words after it. */
export function unitSpan(text, start, end) {
	const behind = /^[\s\u00a0\u202f]?[-\u2010\u2011(]?/.exec(text.slice(end, end + 2))[0];
	const tail = text.slice(end + behind.length, end + 40);
	const found = spelled.find(({ after }) => after.test(tail));
	const head = text.slice(Math.max(0, start - 6), start);
	const ahead = BEFORE.find(([pattern]) => pattern.test(head));
	return { unit: ahead?.[1] ?? found?.unit, before: ahead ? ahead[0].exec(head)[0] : "", after: !ahead && found ? behind + found.after.exec(tail)[0] : "" };
}
const unitAt = (text, start, end) => unitSpan(text, start, end).unit;

/** Numbers that are no dates: `{ text, at, readings, unit?, parts? }`. `parts` are the pieces of "12 345", which may be two numbers. */
export function numbersIn(text) {
	const found = [];
	const rest = text.replace(new RegExp(`(?<![\\d.,])${SCALED.source}(?:\\s?${SCALED.source})*(?:\\s?(\\d{1,3}(?:,\\d{3})|\\d{1,4})(?!\\d|[.,]\\d|\\s?[년월%십백천만억조]))?`, "gu"), (whole, ...groups) => {
		const at = groups.find((part) => typeof part === "number");
		let [value, step, end] = [0, 1, 0];
		for (const part of whole.matchAll(SCALED)) {
			const scale = [...part[2]].reduce((product, sign) => product * HAN[sign], 1);
			const first = readings(part[1])[0];
			[value, step, end] = [value + first.value * scale, first.step * scale, part.index + part[0].length];
		}
		const small = whole.slice(end).trim();
		if (small) [value, step] = [value + readings(small)[0].value, 1];
		found.push({ text: whole.trim(), at, readings: [{ value, step }], unit: unitAt(text, at, at + whole.length) });
		return " ".repeat(whole.length);
	});
	for (const match of rest.matchAll(NUMBER)) {
		const digits = match[0];
		const at = match.index;
		let end = at + digits.length;
		let values = readings(digits);
		const word = /^\s?([a-z]+\.?)(?![\p{L}\d])/iu.exec(rest.slice(end, end + 14));
		const letter = /^([kKMB])(?![\p{L}\d])/u.exec(rest.slice(end, end + 2)) ?? (BEFORE.some(([sign]) => sign.test(rest.slice(Math.max(0, at - 6), at))) ? /^(m|bn)(?![\p{L}\d])/u.exec(rest.slice(end, end + 3)) : null);
		const scale = letter ? { k: 1e3, K: 1e3, m: 1e6, M: 1e6, B: 1e9, bn: 1e9 }[letter[1]] : (WORDS[word?.[1].toLowerCase()] ?? WORDS[word?.[1].toLowerCase().replace(/\.$/, "")]);
		if (scale) {
			end += (letter ?? word)[0].length;
			values = values.map(({ value, step }) => ({ value: Number((value * scale).toPrecision(12)), step: step * scale }));
		} else if (/^(?:st|nd|rd|th)(?![\p{L}\d])/u.test(rest.slice(end, end + 3))) continue;
		const parts = !scale && digits.includes(" ") ? digits.split(" ").map((part) => ({ text: part, at, readings: readings(part) })) : undefined;
		found.push({ text: rest.slice(at, end), at, readings: values, unit: unitAt(rest, at, end), ...(parts ? { parts } : {}) });
	}
	return found.sort((a, b) => a.at - b.at);
}

const close = (a, b) => Math.abs(a - b) <= 1e-9 * Math.max(1, Math.abs(a), Math.abs(b));
export const sameValue = (said, known) => said.readings.some((one) => known.readings.some((other) => close(one.value, other.value)));

// Fractions of BigInts, so that 0.1 + 0.2 is 0.3 and a long formula loses nothing on the way.
const gcd = (a, b) => (b === 0n ? (a < 0n ? -a : a) : gcd(b, a % b));
const fraction = (n, d = 1n) => {
	if (d === 0n) throw new Error("the formula divides by zero");
	const g = gcd(n, d) || 1n;
	return d < 0n ? { n: -n / g, d: -d / g } : { n: n / g, d: d / g };
};
const exactly = {
	"+": (a, b) => fraction(a.n * b.d + b.n * a.d, a.d * b.d),
	"-": (a, b) => fraction(a.n * b.d - b.n * a.d, a.d * b.d),
	"*": (a, b) => fraction(a.n * b.n, a.d * b.d),
	"/": (a, b) => fraction(a.n * b.d, a.d * b.n),
};

/** Significant figures of a number as written: "0.0450" has 3, "1940" has 3, "1,940.0" has 5. */
export function significant(text) {
	const digits = text.replace(/,(?=\d{3}(?!\d))/g, "");
	const [whole, part = ""] = digits.split(".");
	const all = (whole + part).replace(/^0+/, "");
	return part ? all.length : all.replace(/0+$/, "").length || 1;
}

/**
 * The value of a formula of numbers, + - * / and brackets, calculated exactly, with the numbers it used and every sum or
 * difference of two plain numbers (`pairs`), whose units have to agree. Throws on anything else.
 */
export function calculate(formula) {
	const parts = String(formula).match(/\d+(?:[.,]\d+)*|[-+*/()]|[^\s\d]/g) ?? [];
	const used = [];
	const pairs = [];
	const signs = new Set();
	let at = 0;
	const factor = () => {
		const part = parts[at++];
		if (part === "-") {
			const inner = factor();
			return { value: fraction(-inner.value.n, inner.value.d) };
		}
		if (part === "(") {
			const inner = sum();
			if (parts[at++] !== ")") throw new Error("a bracket is not closed");
			return { value: inner.value };
		}
		if (part === undefined || !/^\d/.test(part)) throw new Error(part === undefined ? "the formula ends too early" : `"${part}" is no number; write only numbers, + - * / and brackets`);
		const plain = part.replace(/,(?=\d{3}(?!\d))/g, "");
		if (!/^\d+(?:\.\d+)?$/.test(plain)) throw new Error(`"${part}" is no number; write a point for decimals`);
		const [whole, decimals = ""] = plain.split(".");
		const atom = { text: part, readings: [{ value: Number(plain) }] };
		used.push(atom);
		return { value: fraction(BigInt(whole + decimals), 10n ** BigInt(decimals.length)), atom };
	};
	const row = (next, allowed) => () => {
		let left = next();
		while (allowed.includes(parts[at])) {
			const sign = parts[at++];
			const right = next();
			signs.add(sign);
			if ((sign === "+" || sign === "-") && left.atom && right.atom) pairs.push({ sign, left: left.atom, right: right.atom });
			left = { value: exactly[sign](left.value, right.value) };
		}
		return left;
	};
	const product = row(factor, ["*", "/"]);
	const sum = row(product, ["+", "-"]);
	const { value } = sum();
	if (at < parts.length) throw new Error(`"${parts[at]}" is too much`);
	return { value: Number(value.n) / Number(value.d), exact: value, used, pairs, signs: [...signs] };
}

/** Whether the written number is the result, rounded to its last digit. "5,200" may also stand for 5,201: two of a hundred at most. */
export const roundsTo = (said, result) =>
	said.readings.some(({ value, step }) => {
		const off = Math.abs(Math.abs(result) - value);
		const zeros = step >= 1 ? /0*$/.exec(String(Math.round(value / step)))[0].length : 0;
		return off <= step / 2 + 1e-9 * Math.max(1, value) || (off <= (step * 10 ** zeros) / 2 && off <= value * 0.02);
	});

/** What is written with several points, colons or strokes and is no number: a version, a time, a fraction. Compared letter by letter. */
export const literalsIn = (text) => [...text.matchAll(/(?<![\p{L}\d.,:/])v?(\d+(?:[:/]\d+|(?:\.\d+){2,})(?:[.:/]\d+)*)/gu)].map((match) => ({ text: match[1], at: match.index }));
