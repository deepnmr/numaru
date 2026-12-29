#!/usr/bin/env node
// Puts the old and the new picture of one case side by side, at the same scale, under one line of text:
//   node pair.mjs <before.png> <after.png> <pair.png> [--title "cart, empty, 390, dark"]
import { readFileSync } from "node:fs";
import { launch } from "./browser.mjs";
import { readPng } from "./visual-qa.mjs";

async function main(argv) {
	const flag = argv.indexOf("--title");
	const title = flag >= 0 ? argv.splice(flag, 2)[1] : "";
	if (argv.length !== 3 || title === undefined) throw new Error('usage: pair.mjs <before.png> <after.png> <pair.png> [--title "<case>"]');
	const [before, after, out] = argv;
	const pictures = [before, after].map((path) => {
		const file = readFileSync(path);
		const { width, height } = readPng(file);
		return { width, height, source: `data:image/png;base64,${file.toString("base64")}` };
	});
	const browser = await launch();
	try {
		const width = pictures[0].width + pictures[1].width + 72;
		const page = await browser.newPage({ viewport: { width, height: 600 } });
		await page.setContent('<style>body{margin:0;padding:24px;background:#777;color:#fff;font:28px/40px sans-serif}div{display:flex;gap:24px;align-items:flex-start}figure{margin:0}img{display:block}</style><p style="margin:0 0 12px"></p><div></div>');
		await page.evaluate(
			async ([line, items]) => {
				document.querySelector("p").textContent = line;
				for (const [index, item] of items.entries()) {
					const figure = document.querySelector("div").appendChild(document.createElement("figure"));
					figure.append(index === 0 ? "before" : "after");
					const image = figure.appendChild(document.createElement("img"));
					Object.assign(image, { src: item.source, width: item.width, height: item.height });
					await image.decode();
				}
			},
			[title, pictures],
		);
		await page.screenshot({ path: out, fullPage: true });
	} finally {
		await browser.close();
	}
	console.log(JSON.stringify({ pair: out, sameSize: pictures[0].width === pictures[1].width && pictures[0].height === pictures[1].height }));
}

main(process.argv.slice(2)).catch((error) => {
	console.error(`pair: ${error.message}`);
	process.exitCode = 1;
});
