// Runs inside the page: Playwright sends the source of `collect`, so it uses nothing from outside itself.

/** Every text the page draws, with its place and ink, and what can be told without looking at pixels. */
export function collect() {
	const round = (value) => Math.round(value * 10) / 10;
	const squeeze = (text) => text.replace(/\s+/g, " ").trim();
	const brush = Object.assign(document.createElement("canvas"), { width: 1, height: 1 }).getContext("2d", { willReadFrequently: true });
	const known = new Map();
	const rgba = (color) => {
		if (!known.has(color)) {
			brush.clearRect(0, 0, 1, 1);
			brush.fillStyle = "transparent";
			brush.fillStyle = color;
			brush.fillRect(0, 0, 1, 1);
			const [red, green, blue, alpha] = brush.getImageData(0, 0, 1, 1).data;
			known.set(color, [red, green, blue, alpha / 255]);
		}
		return known.get(color);
	};
	const nameOf = (element) => {
		const parts = [];
		for (let node = element; node && node !== document.documentElement && parts.length < 4; node = node.parentElement) {
			if (node.id) {
				parts.unshift(`#${CSS.escape(node.id)}`);
				break;
			}
			const like = [...(node.parentElement?.children ?? [])].filter((other) => other.tagName === node.tagName);
			const [first] = node.classList;
			parts.unshift(node.localName + (first ? `.${CSS.escape(first)}` : "") + (like.length > 1 ? `:nth-of-type(${like.indexOf(node) + 1})` : ""));
		}
		return parts.join(" > ");
	};
	const chainOf = (element) => {
		const chain = [];
		for (let node = element; node; node = node.parentElement) chain.push(node);
		return chain;
	};
	const styles = new Map();
	const styleOf = (element) => {
		if (!styles.has(element)) styles.set(element, getComputedStyle(element));
		return styles.get(element);
	};
	const number = (value) => parseFloat(value) || 0;
	const accepted = (element, kind) => {
		const mark = element.closest("[data-measure-ok]")?.dataset.measureOk;
		return mark !== undefined && (mark.trim() === "" || mark.split(/[\s,]+/).includes(kind));
	};
	const found = [];
	const report = (kind, element, text, level = "defect") => {
		if (!element || !accepted(element, kind)) found.push({ kind, level, at: element ? nameOf(element) : "page", text });
	};
	const onlySpoken = (element) => {
		const { clip, clipPath, overflowX } = styleOf(element);
		return /^rect\((?:0px|1px)[, ]+(?:0px|1px)[, ]+(?:0px|1px)[, ]+(?:0px|1px)\)$/.test(clip) || /^inset\((?:50|100)%/.test(clipPath) || (overflowX !== "visible" && element.offsetWidth <= 2 && element.offsetHeight <= 2);
	};
	const shown = (element) => element.checkVisibility({ opacityProperty: true, visibilityProperty: true }) && !chainOf(element).some(onlySpoken);
	const linesOf = (element) => {
		const lines = [];
		for (const node of element.childNodes) {
			if (node.nodeType !== Node.TEXT_NODE || !node.data.trim()) continue;
			const range = document.createRange();
			range.selectNodeContents(node);
			for (const box of range.getClientRects()) {
				if (box.width < 1 || box.height < 1) continue;
				const same = lines.find((line) => Math.abs(line.top - box.top) < box.height / 2);
				if (same) Object.assign(same, { left: Math.min(same.left, box.left), right: Math.max(same.right, box.right), top: Math.min(same.top, box.top), bottom: Math.max(same.bottom, box.bottom) });
				else lines.push({ left: box.left, right: box.right, top: box.top, bottom: box.bottom });
			}
		}
		return lines;
	};
	const around = (lines) => ({ left: Math.min(...lines.map((line) => line.left)), right: Math.max(...lines.map((line) => line.right)), top: Math.min(...lines.map((line) => line.top)), bottom: Math.max(...lines.map((line) => line.bottom)) });
	const onPage = (line) => ({ left: line.left + scrollX, right: line.right + scrollX, top: line.top + scrollY, bottom: line.bottom + scrollY });

	const texts = [];
	const add = (element, lines, own, color) => {
		const style = styleOf(element);
		const chain = chainOf(element);
		const scale = element instanceof SVGGraphicsElement ? Math.abs(element.getScreenCTM()?.d ?? 1) : 1;
		const faded = chain.find((node) => number(styleOf(node).opacity) < 1);
		const within = faded ? chain.slice(0, chain.indexOf(faded) + 1).map((node) => rgba(styleOf(node).backgroundColor)).find((ground) => ground[3] > 0.99) : undefined;
		texts.push({
			element,
			lines,
			own,
			chain,
			size: number(style.fontSize) * scale,
			weight: number(style.fontWeight),
			inks: color,
			opacity: chain.reduce((product, node) => product * number(styleOf(node).opacity), 1),
			within,
		});
	};
	for (const element of document.body.querySelectorAll("*")) {
		if (!shown(element) || element.closest("script,style,noscript,template,title,option,video,audio,canvas,iframe,object")) continue;
		const style = styleOf(element);
		const field = element.matches("input,textarea");
		if (field && !["hidden", "checkbox", "radio", "file", "image", "range", "color"].includes(element.type)) {
			const example = element.matches(":placeholder-shown");
			const own = squeeze(example ? element.placeholder : element.type === "password" ? "" : element.value);
			const box = element.getBoundingClientRect();
			if (own) add(element, [box], own, [rgba((example ? getComputedStyle(element, "::placeholder") : style).webkitTextFillColor)]);
			continue;
		}
		const own = squeeze([...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).map((node) => node.data).join(" "));
		if (!own) continue;
		const lines = linesOf(element);
		if (lines.length === 0) continue;
		const painted = [style.backgroundClip, style.webkitBackgroundClip].some((value) => value?.includes("text"));
		if (painted) {
			const stops = [...style.backgroundImage.matchAll(/(?:rgba?|hsla?|okl(?:ab|ch)|l(?:ab|ch)|color)\([^()]*\)|#[0-9a-f]{3,8}\b/gi)].map(([stop]) => rgba(stop));
			element.setAttribute("data-numaru-painted", "");
			add(element, lines, own, stops);
		} else if (element instanceof SVGElement) {
			const [red, green, blue, alpha] = rgba(style.fill);
			add(element, lines, own, style.fill.startsWith("url") ? [] : [[red, green, blue, alpha * number(style.fillOpacity)]]);
		} else add(element, lines, own, [rgba(style.webkitTextFillColor)]);
	}

	const isHeading = (element) => element.matches("h1,h2,h3,h4,h5,h6,[role=heading]");
	const korean = (text) => (text.match(/[\u1100-\u11ff\u3130-\u318f\uac00-\ud7a3]/g) ?? []).length * 2 >= (text.match(/\p{L}/gu) ?? []).length;
	const code = (element) => element.closest("pre,code,kbd,samp,var,sub,sup") !== null;
	const smallPrint = (element) => element.closest("small,footer,[class*=legal],[class*=copyright],[class*=footnote],[class*=disclaimer]") !== null;
	const reading = "p,li,dd,blockquote,td,article,section,main,div";

	const small = new Map();
	for (const { element, own, size, chain } of texts) {
		if (code(element) || element.closest("[aria-hidden=true]")) continue;
		const least = smallPrint(element) ? 10 : own.length > 20 && element.matches(reading) && !element.closest("nav,button,a,label,figcaption,summary") ? 12 : 11;
		if (/[\p{L}\p{N}]{2}/u.test(own) && size < least - 0.1 && !accepted(element, "small")) {
			const key = `${round(size)}px, below ${least}px`;
			small.set(key, [...(small.get(key) ?? []), { element, own }]);
		}
		const spacing = number(styleOf(element).letterSpacing) / size;
		if (own.length > 10 && spacing < -0.045) report("spacing", element, `letters stand ${spacing.toFixed(3)}em closer; -0.04em is the least`, "look");
		if (own.length > 20 && spacing > 0.05 && styleOf(element).textTransform !== "uppercase" && own !== own.toUpperCase()) report("spacing", element, `letters of running text stand ${spacing.toFixed(3)}em apart`, "look");
		if (styleOf(element).textTransform === "uppercase" && own.length >= 80 && !chain.some(isHeading)) report("capitals", element, "a whole paragraph in capitals", "look");
	}
	for (const [size, [first, ...more]] of small) report("small", first.element, `"${first.own.slice(0, 40)}" is ${size}${more.length ? `, and ${more.length} more texts` : ""}`);

	const blocks = [...new Set(texts.filter(({ element }) => !(element instanceof SVGElement)).map(({ chain }) => chain.find((node) => !/^(inline|contents|ruby)/.test(styleOf(node).display))))].filter(Boolean);
	for (const block of blocks) {
		const inside = texts.filter(({ chain }) => chain.includes(block) && chain.find((node) => !/^(inline|contents|ruby)/.test(styleOf(node).display)) === block);
		const lines = [];
		for (const line of inside.flatMap((item) => item.lines).toSorted((a, b) => a.top - b.top)) {
			const same = lines.find((other) => Math.min(other.bottom, line.bottom) - Math.max(other.top, line.top) > (line.bottom - line.top) / 2);
			if (same) Object.assign(same, around([same, line]));
			else lines.push({ ...line });
		}
		const text = squeeze(inside.map((item) => item.own).join(" "));
		const style = styleOf(block);
		const size = number(style.fontSize);
		const widths = lines.map((line) => line.right - line.left);
		const perPixel = text.length / widths.reduce((sum, width) => sum + width, 0);
		if (isHeading(block)) {
			if (lines.length > 1 && lines.length < 4 && text.includes(" ") && !/balance|pretty/.test(style.textWrap ?? "") && widths.at(-1) < widths.at(-2) * 0.35) report("last line", block, `the last line of "${text.slice(0, 40)}" is ${Math.round((widths.at(-1) / widths.at(-2)) * 100)}% as wide as the one above`, "look");
			continue;
		}
		if (lines.length < 2 || code(block) || block.closest("button,select,nav,[role=button]") || style.whiteSpace.startsWith("pre")) continue;
		if (text.length > 80 && widths.filter((width) => width * perPixel > 85).length > 1) report("long lines", block, `lines of ${Math.round(Math.max(...widths) * perPixel)} characters; 65 to 75 read well, 80 is the most`);
		const least = korean(text) ? 1.35 : 1.3;
		const height = number(style.lineHeight) / size;
		if (text.length > 50 && size < 24 && height > 0 && height < least - 0.005 && !(number(style.fontWeight) >= 600 && lines.length < 3)) report("tight lines", block, `line height ${height.toFixed(2)}; ${least} is the least for running text`);
	}

	const clips = (value) => value === "hidden" || value === "clip";
	const scrolls = (value) => value === "auto" || value === "scroll";
	for (const { element, own, lines, size, chain } of texts) {
		if (element instanceof SVGElement || element.matches("input,textarea") || element.closest("[aria-hidden=true]")) continue;
		const text = around(lines);
		for (const [index, node] of chain.entries()) {
			if (node === document.body) break;
			const style = styleOf(node);
			const below = chain.slice(0, index);
			if (/^(inline|contents)$/.test(style.display)) continue;
			if (style.textOverflow === "ellipsis" || number(style.webkitLineClamp) > 0) break;
			const box = node.getBoundingClientRect();
			if (box.width <= 2 || box.height <= 2) break;
			const free = below.some((inner) => /absolute|fixed|sticky/.test(styleOf(inner).position) || styleOf(inner).transform !== "none" || styleOf(inner).translate !== "none");
			const over = { x: Math.max(box.left - text.left, text.right - box.right), y: Math.max(box.top - text.top, text.bottom - box.bottom) };
			const outside = text.right <= box.left || text.left >= box.right || text.bottom <= box.top || text.top >= box.bottom;
			const cut = (clips(style.overflowX) && over.x > 1) || (clips(style.overflowY) && over.y > size * 0.35);
			if (!free && !outside && cut) report("cut", element, `${round(Math.max(over.x, over.y))}px of "${own.slice(0, 40)}" are cut off by ${nameOf(node)}`);
			if (cut || outside || free || scrolls(style.overflowX) || scrolls(style.overflowY) || node.matches("marquee,[aria-roledescription]")) break;
			const drawn = rgba(style.backgroundColor)[3] > 0.05 || ["Top", "Right", "Bottom", "Left"].some((side) => number(style[`border${side}Width`]) > 0 && rgba(style[`border${side}Color`])[3] > 0.05);
			if (!drawn || (over.x <= Math.max(2, size * 0.25) && over.y <= size * 0.5)) continue;
			report("spill", element, `"${own.slice(0, 40)}" reaches ${round(Math.max(over.x, over.y))}px out of ${nameOf(node)}`);
			break;
		}
	}

	const pinned = (chain) => chain.some((node) => /fixed|sticky/.test(styleOf(node).position));
	const overlaps = [];
	const area = (line) => (line.right - line.left) * (line.bottom - line.top);
	const byTop = texts.map((item, index) => ({ item, index, box: around(item.lines) })).filter(({ item }) => item.own.length > 1 && !pinned(item.chain)).toSorted((a, b) => a.box.top - b.box.top);
	for (const [at, one] of byTop.entries())
		for (const other of byTop.slice(at + 1)) {
			if (other.box.top >= one.box.bottom) break;
			if (other.box.left >= one.box.right || other.box.right <= one.box.left || one.item.chain.includes(other.item.element) || other.item.chain.includes(one.item.element) || one.item.own === other.item.own) continue;
			let shared = 0;
			for (const a of one.item.lines) for (const b of other.item.lines) shared += Math.max(0, Math.min(a.right, b.right) - Math.max(a.left, b.left)) * Math.max(0, Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top));
			const least = Math.min(...[one, other].map(({ item }) => item.lines.reduce((sum, line) => sum + area(line), 0)));
			if (shared / least >= 0.45 && !accepted(one.item.element, "overlap") && !accepted(other.item.element, "overlap")) overlaps.push([one.index, other.index, nameOf(one.item.chain.find((node) => node.contains(other.item.element)))]);
		}

	const headings = [...document.querySelectorAll("h1,h2,h3,h4,h5,h6,[role=heading]")].filter((heading) => shown(heading) && squeeze(heading.textContent) && !heading.closest("[aria-hidden=true],[inert]"));
	const levelOf = (heading) => number(heading.getAttribute("aria-level")) || number(heading.localName.slice(1)) || 2;
	for (const [index, heading] of headings.entries()) {
		const before = headings[index - 1];
		if (!before || levelOf(heading) <= levelOf(before) + 1 || (heading.closest("footer,[role=contentinfo]") && !before.closest("footer,[role=contentinfo]"))) continue;
		report("heading order", heading, `level ${levelOf(before)} "${squeeze(before.textContent).slice(0, 40)}" is followed by level ${levelOf(heading)} "${squeeze(heading.textContent).slice(0, 40)}"`);
	}

	const usual = (sizes) => {
		const counts = new Map();
		for (const size of sizes) counts.set(size, (counts.get(size) ?? 0) + 1);
		return [...counts].toSorted((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0];
	};
	const steps = [1, 2, 3, 4, 5, 6].map((level) => ({ name: `h${level}`, size: usual(headings.filter((heading) => levelOf(heading) === level).map((heading) => number(styleOf(heading).fontSize))) })).filter(({ size }) => size);
	const body = usual(texts.filter(({ element, own }) => own.length > 2 && !isHeading(element) && element.closest("p,li,td,dd,blockquote")).map(({ size }) => round(size)));
	if (body) steps.push({ name: "text", size: body });
	const said = steps.map(({ name, size }) => `${name} ${round(size)}px`).join(", ");
	const rises = steps.slice(1).map(({ size }, index) => steps[index].size / size);
	if (steps.length > 2 && steps[0].size >= steps.at(-1).size && rises.every((rise) => rise < 1.245)) report("flat type", undefined, `no step between sizes reaches 1.25: ${said}`);
	else if (rises.some((rise) => rise < 1.245)) report("type steps", undefined, `a step between sizes is below 1.25: ${said}`, "look");

	for (const image of document.images) {
		if (!shown(image) && image.getAttribute("src")) continue;
		if (!image.getAttribute("src") && !image.getAttribute("srcset") && !image.closest("picture")?.querySelector("source")) report("image", image, "an image without a source");
		else if (image.complete && image.naturalWidth === 0 && image.loading !== "lazy") report("image", image, `an image that did not load: ${image.currentSrc.slice(0, 120)}`);
	}
	for (const element of document.querySelectorAll("[hidden]:not([hidden=until-found]),dialog:not([open]):not([popover])")) {
		if (styleOf(element).display !== "none" && !element.parentElement.closest("[hidden]") && shown(element) && element.offsetHeight > 0) report("not hidden", element, `${element.hidden ? "it has the attribute hidden" : "it is a closed dialog"} and is shown all the same, since a style sets display: ${styleOf(element).display}. Add [hidden] { display: none !important }`);
	}
	if (!document.querySelector("meta[name=viewport]")) report("phone", undefined, "no <meta name=viewport>: phones draw the page 980 wide and shrink it");

	const roots = [...document.body.querySelectorAll("*")];
	return {
		texts: texts.map(({ element, lines, own, size, weight, inks, opacity, within, chain }) => ({
			at: nameOf(element),
			own: own.slice(0, 80),
			lines: lines.map(onPage),
			size: round(size),
			weight,
			inks,
			opacity,
			within,
			best: inks.length > 1,
			letters: /[\p{L}\p{N}]/u.test(own),
			idle: chain.some((node) => node.matches(":disabled,[aria-disabled=true]")) || (element.closest("label")?.control?.disabled ?? false),
			accepted: accepted(element, "contrast"),
		})),
		overlaps,
		found,
		notSeen: { shadowRoots: roots.filter((element) => element.shadowRoot).length, frames: document.querySelectorAll("iframe").length, canvases: document.querySelectorAll("canvas").length },
	};
}
