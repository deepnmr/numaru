// The box of every control at rest, under the pointer, with the keyboard focus and pressed. The browser is told that a
// control is in the state, so nothing is clicked, sent or opened. What scripts do on hover is not seen.

const MOST = 150;
const ALIKE = 3;
const STATES = { hover: ["hover"], focus: ["focus", "focus-visible", "focus-within"], pressed: ["hover", "active"] };

/** Runs in the page: numbers the controls and what holds them. */
function number([most, alike]) {
	const controls = "a[href],button,select,textarea,input:not([type=hidden]),summary,[role=button],[role=link],[role=tab],[role=menuitem],[role=option],[role=switch],[role=checkbox],[role=radio],[tabindex]:not([tabindex^='-'])";
	const kinds = new Map();
	let next = 0;
	const mark = (element) => (element.dataset.numaruN ??= String(next++));
	const chosen = [];
	let left = 0;
	for (const element of document.body.querySelectorAll(controls)) {
		const box = element.getBoundingClientRect();
		if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) || box.width <= 2 || box.height <= 2 || box.right <= 0 || box.left >= innerWidth || box.bottom + scrollY <= 0 || element.matches(":disabled,[aria-disabled=true]")) continue;
		const accepted = element.closest("[data-measure-ok]")?.dataset.measureOk;
		if (accepted !== undefined && (accepted.trim() === "" || accepted.split(/[\s,]+/).includes("state box"))) continue;
		const kind = `${element.localName}#${element.id.replace(/\d+/g, "")}.${element.className}|${element.parentElement.localName}.${element.parentElement.className}`;
		kinds.set(kind, (kinds.get(kind) ?? 0) + 1);
		if (kinds.get(kind) > alike) continue;
		if (chosen.length >= most) {
			left++;
			continue;
		}
		const holders = [];
		for (let node = element.parentElement; node && node !== document.documentElement && holders.length < 4; node = node.parentElement) holders.push(mark(node));
		const name = (element.getAttribute("aria-label") || element.innerText || element.getAttribute("placeholder") || element.localName).trim().replace(/\s+/g, " ").slice(0, 40);
		chosen.push({ n: mark(element), holders, name, at: element.localName + (element.id ? `#${element.id}` : [...element.classList].map((part) => `.${part}`).join("")) });
	}
	return { chosen, left };
}

/** Runs in the page: sizes as laid out, which moving and scaling by `transform` does not change. */
function boxes(n) {
	const element = document.querySelector(`[data-numaru-n="${n}"]`);
	const box = element.getBoundingClientRect();
	const scale = { x: element.offsetWidth ? box.width / element.offsetWidth : 1, y: element.offsetHeight ? box.height / element.offsetHeight : 1 };
	const range = document.createRange();
	range.selectNodeContents(element);
	const inside = element.matches("input,select,textarea") ? undefined : range.getBoundingClientRect();
	const style = getComputedStyle(element);
	const next = element.nextElementSibling;
	const holder = element.parentElement;
	return {
		width: element.offsetWidth ?? box.width,
		height: element.offsetHeight ?? box.height,
		"start of its content": inside?.width ? (inside.left - box.left) / scale.x : parseFloat(style.borderLeftWidth) + parseFloat(style.paddingLeft),
		"width of its content": inside?.width ? inside.width / scale.x : 0,
		"place of its neighbour": next instanceof HTMLElement ? next.offsetLeft + next.offsetTop : 0,
		"size of what holds it": holder.offsetWidth + holder.offsetHeight,
	};
}

export async function stateBoxes(page) {
	const { chosen, left } = await page.evaluate(number, [MOST, ALIKE]);
	const session = await page.context().newCDPSession(page);
	const found = [];
	try {
		await session.send("DOM.enable");
		await session.send("CSS.enable");
		const { root } = await session.send("DOM.getDocument", { depth: 0 });
		const nodes = new Map();
		const nodeOf = async (n) => {
			if (!nodes.has(n)) nodes.set(n, (await session.send("DOM.querySelector", { nodeId: root.nodeId, selector: `[data-numaru-n="${n}"]` })).nodeId);
			return nodes.get(n);
		};
		const force = async (n, forcedPseudoClasses) => session.send("CSS.forcePseudoState", { nodeId: await nodeOf(n), forcedPseudoClasses });
		for (const { n, holders, name, at } of chosen) {
			const before = await page.evaluate(boxes, n);
			for (const [state, classes] of Object.entries(STATES)) {
				const around = classes.filter((item) => item === "hover" || item === "focus-within");
				await force(n, classes);
				for (const holder of holders) await force(holder, around);
				const after = await page.evaluate(boxes, n);
				for (const one of [n, ...holders]) await force(one, []);
				const [what] = Object.keys(before).filter((key) => Math.abs(after[key] - before[key]) > 0.5);
				if (!what) continue;
				const amount = (value) => Math.round(value * 10) / 10;
				found.push({ kind: "state box", level: "defect", at, text: `"${name}": ${state} changes the ${what} from ${amount(before[what])}px to ${amount(after[what])}px. Keep the room at rest, change only colors, outline, shadow or transform` });
				break;
			}
		}
	} finally {
		await session.detach();
	}
	return { found, tried: chosen.length, left };
}
