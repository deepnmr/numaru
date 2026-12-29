// Small questions to a page. Each function runs inside it and uses nothing from outside itself.

/** Text that is there and cannot be seen. What waits for a click (dialogs, menus, tabs) is left out. */
export function hiddenText() {
	const waits = "[hidden],[inert],[aria-hidden=true],dialog,nav,[popover],[role=dialog],[role=alertdialog],[role=menu],[role=listbox],[role=tooltip],[role=tabpanel],[role=status],[role=alert],select,script,style,noscript,template";
	const closed = new Set([...document.querySelectorAll("[aria-controls][aria-expanded=false],[aria-controls][aria-selected=false]")].flatMap((control) => control.getAttribute("aria-controls").split(/\s+/)));
	let [all, hidden, first] = [0, 0, ""];
	for (const element of document.body.querySelectorAll("*")) {
		const length = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE).reduce((sum, node) => sum + node.data.trim().length, 0);
		if (length === 0 || element.closest(waits) || !element.checkVisibility()) continue;
		let node = element;
		while (node && !closed.has(node.id)) node = node.parentElement;
		if (node) continue;
		all += length;
		if (element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) continue;
		hidden += length;
		first ||= element.textContent.trim().slice(0, 40);
	}
	return { all, hidden, first };
}

/** How wide the page is, and which element reaches furthest. */
export function widest() {
	const { scrollWidth, clientWidth } = document.documentElement;
	if (scrollWidth <= clientWidth) return undefined;
	let [end, name] = [clientWidth, ""];
	for (const element of document.body.querySelectorAll("*")) {
		const box = element.getBoundingClientRect();
		if (box.width === 0 || box.right <= end + 0.5) continue;
		let node = element.parentElement;
		while (node && node !== document.body && getComputedStyle(node).overflowX === "visible") node = node.parentElement;
		if (node && node !== document.body) continue;
		[end, name] = [box.right, element.localName + (element.id ? `#${element.id}` : [...element.classList].map((part) => `.${part}`).join(""))];
	}
	return { wide: scrollWidth, name };
}

/** Ends every motion that has an end and stops the others, so that two pictures of the page are alike. */
export function rest() {
	for (const motion of document.getAnimations()) {
		if (motion.timeline !== document.timeline) continue;
		if (Number.isFinite(motion.effect?.getComputedTiming().endTime)) motion.finish();
		else motion.cancel();
	}
}
