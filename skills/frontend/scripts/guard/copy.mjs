// Texts that give a generated page away: advertising where a fact belongs, emoji as symbols, badges and figures that say nothing.

const PRAISE = new RegExp(
	[
		"\\b(?:seamless|effortless)(?:ly)?\\b",
		"\\bsupercharge[sd]?\\b",
		"\\bunlock (?:the (?:full )?power|the full potential|your (?:full )?potential)\\b",
		"\\bat a glance\\b",
		"\\b(?:cutting[- ]edge|next[- ]level|world[- ]class|game[- ]chang(?:er|ing))\\b",
		"\\brevolutioni[sz]e\\b",
		"\\belevate your\\b",
		"한눈에|손쉽게|스마트한|혁신적인",
	].join("|"),
	"giu",
);
const EMOJI = /\p{Emoji_Presentation}|\p{Extended_Pictographic}\uFE0F/u;
const LOUD_LABEL = /^(?:new!?|hot|trending|popular|featured|ai|ai[- ]powered|premium|recommended|best|신규|인기|추천|베스트)$/i;
const NUMBER = "(?:\\d{1,3}(?:[.,]\\d{3})+|\\d+)(?:[.,]\\d+)?";
const BOAST = new RegExp(`^(?:[$€£¥₩]?${NUMBER}\\s*(?:[kmb]|%)?\\s*\\+|${NUMBER}\\s*[x×]|24/7)$`, "i");
const SPOKEN = new Set(["aria-label", "title", "alt", "placeholder"]);
const LIVE = /^(?:data-(?:status|state)|aria-(?:current|selected|pressed|checked|expanded|busy|invalid|disabled|valuenow))$/;

export const classesOf = (element) => element.attributes.filter(({ name }) => /^(?::|v-bind:|\[)?(?:class|class:list|ngclass\]|tw)$|class(?:name)?$/i.test(name)).flatMap((attribute) => {
	const parts = attribute.code ? attribute.strings.map(({ text }) => text) : [attribute.text ?? ""];
	return parts.flatMap((part) => part.split(/[\s"'`{}]+/).filter(Boolean));
});

const isBadge = (element) => element !== undefined && !element.attributes.some(({ name }) => LIVE.test(name)) && (/^(?:Badge|Chip|Pill|Tag)$/.test(element.name) || classesOf(element).some((name) => /^(?:badge|chip|pill|tag)(?:$|[-_])/.test(name)));
const isFigure = (element) => /^(?:Stat|Metric|Kpi|KPI)s?(?:[A-Z]\w*)?$/.test(element.name) || classesOf(element).some((name) => /^(?:stats?|metrics?|kpi)(?:$|[-_])/.test(name));
const inFigure = (element) => {
	for (let one = element; one; one = one.parent) if (isFigure(one)) return true;
	return false;
};

function emojiAt(text) {
	const plain = text.search(EMOJI);
	if (plain >= 0) return plain;
	for (const found of text.matchAll(/&#(?:x([0-9a-f]{1,6})|(\d{1,7}));/gi)) {
		const point = found[1] ? parseInt(found[1], 16) : Number(found[2]);
		if (point <= 0x10ffff && EMOJI.test(String.fromCodePoint(point))) return found.index;
	}
	return -1;
}

const written = (attribute) => (attribute.code ? /^\s*(["'`])([^"'`]*)\1\s*$/.exec(attribute.text)?.[2] : attribute.text);

export function inCopy({ elements, texts }) {
	const found = [];
	const report = (rule, at) => found.push({ rule, at });
	const wording = (text, at) => {
		for (const { index } of text.matchAll(PRAISE)) report("promo-copy", at + index);
		const emoji = emojiAt(text);
		if (emoji >= 0) report("emoji-icon", at + emoji);
	};
	for (const { text, at, element } of texts) {
		wording(text, at);
		const label = text.trim();
		const start = at + text.indexOf(label);
		if (isBadge(element) && LOUD_LABEL.test(label.replace(/[\p{Extended_Pictographic}\uFE0F]/gu, "").trim())) report("decorative-badge", start);
		if (BOAST.test(label) && inFigure(element)) report("vanity-stat", start);
	}
	for (const element of elements.filter(({ hidden, parent }) => !hidden && !parent?.unseen))
		for (const attribute of element.attributes) {
			const text = written(attribute);
			if (!text?.trim()) continue;
			const at = attribute.at + attribute.text.indexOf(text);
			if (SPOKEN.has(attribute.name)) wording(text, at);
			if (attribute.name === "value" && isFigure(element) && BOAST.test(text.trim())) report("vanity-stat", at);
		}
	return found;
}
