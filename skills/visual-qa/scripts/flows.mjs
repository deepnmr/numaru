// What a page shows while an answer is missing, after a refusal, and when a button is pressed twice. The page and its
// server are the real ones; only the answer to the named request is held back or replaced.

const CASES = ["held", "failed", "dropped", "twice"];

/** Reads `held:/api/items` or `twice:/api/items on #save`. Undefined when it is neither. */
export function readFlow(name, text) {
	const [, kind, address, selector] = /^(\w+):(\S+)(?: on (.+))?$/.exec(text) ?? [];
	if (!CASES.includes(kind) || (kind === "twice" && !selector)) return undefined;
	return { name, kind, address, selector };
}

/** Goes through one case. `open` loads the page, `shoot` takes a picture under a name. Returns the requests that left. */
export async function runFlow(page, { name, kind, address, selector }, { open, shoot }) {
	const requests = [];
	let watching = !selector;
	let release;
	const gate = new Promise((done) => (release = done));
	let noticed;
	const sent = new Promise((done) => (noticed = done));
	await page.route(
		(url) => url.href.includes(address),
		async (route) => {
			const request = route.request();
			if (!watching || (!selector && request.resourceType() === "document")) return route.continue();
			requests.push(`${request.method()} ${new URL(request.url()).pathname}`);
			noticed(true);
			if (kind === "failed") return route.fulfill({ status: 500, contentType: "text/plain", body: "refused by visual-qa" });
			if (kind === "dropped") return route.abort("connectionfailed");
			await gate;
			return route.continue().catch(() => undefined);
		},
	);
	try {
		await open();
		let place;
		if (selector) {
			const target = page.locator(selector).first();
			await target.scrollIntoViewIfNeeded({ timeout: 5000 });
			const box = await target.boundingBox();
			place = box && [box.x + box.width / 2, box.y + box.height / 2];
			watching = true;
			await target.click({ timeout: 5000 });
		}
		if (!(await Promise.race([sent, page.waitForTimeout(5000)]))) throw new Error(`no request to an address with ${address} was sent`);
		if (kind === "failed" || kind === "dropped") {
			await page.waitForTimeout(700);
			await shoot(`${name}-${kind}`);
			return requests;
		}
		await page.waitForTimeout(300);
		if (kind === "twice" && place) {
			await page.mouse.click(...place);
			await page.waitForTimeout(300);
		}
		await shoot(`${name}-pending`);
		release();
		await page.waitForTimeout(700);
		await shoot(`${name}-settled`);
		return requests;
	} finally {
		release();
	}
}
