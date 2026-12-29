// Runs inside the page. The markup says what a chart means, the browser says what it drew:
//   data-axis-max="600" on the plot (data-axis="x" when values run sideways), data-value="468" on each bar or segment,
//   with data-point on the marks of a line or scatter, data-series="refunds" on everything in the color of that series,
//   data-partial on the bar of a period that is not over, which may look different.

export function readChart() {
	const problems = [];
	const amount = (value) => Math.round(value * 10) / 10;
	const nameOf = (element) => element.getAttribute("aria-label") || element.textContent.trim().slice(0, 30) || element.className.baseVal || element.className || element.localName;
	let [bars, points] = [0, 0];
	for (const plot of document.querySelectorAll("[data-axis-max]")) {
		const most = Number(plot.dataset.axisMax);
		if (!(most > 0)) {
			problems.push(`data-axis-max="${plot.dataset.axisMax}" is no number above zero`);
			continue;
		}
		const sideways = plot.dataset.axis === "x";
		const frame = plot.getBoundingClientRect();
		const style = getComputedStyle(plot);
		const inner = { left: frame.left + parseFloat(style.borderLeftWidth || 0), right: frame.right - parseFloat(style.borderRightWidth || 0), top: frame.top + parseFloat(style.borderTopWidth || 0), bottom: frame.bottom - parseFloat(style.borderBottomWidth || 0) };
		const length = sideways ? inner.right - inner.left : inner.bottom - inner.top;
		const slack = Math.max(1.5, length / 100);
		const stacks = new Map();
		for (const mark of plot.querySelectorAll("[data-value]")) {
			const value = Number(mark.dataset.value);
			const box = mark.getBoundingClientRect();
			if (mark.dataset.value.trim() === "" || !Number.isFinite(value)) {
				problems.push(`data-value="${mark.dataset.value}" on "${nameOf(mark)}" is no number; missing data gets no bar and the words "no data"`);
				continue;
			}
			const wanted = (value / most) * length;
			if ("point" in mark.dataset) {
				points++;
				const drawn = sideways ? (box.left + box.right) / 2 - inner.left : inner.bottom - (box.top + box.bottom) / 2;
				if (Math.abs(drawn - wanted) > slack) problems.push(`the point ${value} of "${nameOf(mark)}" stands at ${amount(drawn)}px; ${value} of ${most} on ${amount(length)}px is ${amount(wanted)}px`);
				continue;
			}
			bars++;
			const drawn = sideways ? box.width : box.height;
			if (Math.abs(drawn - wanted) > slack) problems.push(`the bar ${value} of "${nameOf(mark)}" is ${amount(drawn)}px long; ${value} of ${most} on ${amount(length)}px is ${amount(wanted)}px`);
			if (value === 0) continue;
			const gap = sideways ? box.left - inner.left : inner.bottom - box.bottom;
			const known = stacks.get(mark.parentElement);
			if (known === undefined || gap < known.gap) stacks.set(mark.parentElement, { gap, mark });
		}
		for (const { gap, mark } of stacks.values()) if (Math.abs(gap) > slack) problems.push(`"${nameOf(mark)}" starts ${amount(gap)}px off the base line`);
	}

	const series = new Map();
	for (const element of document.querySelectorAll("[data-series]")) {
		if ("partial" in element.dataset) continue;
		const style = getComputedStyle(element);
		const none = (color) => color === "none" || color === "rgba(0, 0, 0, 0)" || color === "transparent";
		const color = element instanceof SVGElement ? (none(style.fill) ? style.stroke : style.fill) : none(style.backgroundColor) ? style.color : style.backgroundColor;
		const name = element.dataset.series;
		if (!series.has(name)) series.set(name, color);
		else if (series.get(name) !== color) problems.push(`series "${name}" is ${series.get(name)} in one place and ${color} in "${nameOf(element)}"`);
	}
	const owner = new Map();
	for (const [name, color] of series) {
		if (owner.has(color)) problems.push(`series "${name}" and "${owner.get(color)}" have the same color ${color}`);
		owner.set(color, name);
	}
	return { problems, bars, points, series: series.size };
}
