import { check, equal } from "../lib.mjs";

export default async function layerStatus(world) {
	const run = await world.ask("hello");
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-400)}`);
	const status = run.events.find((event) => event.type === "layer_status");
	check(status !== undefined, `no layer_status record; types: ${[...new Set(run.events.map((event) => event.type))].join(",")}`);
	equal({ command: status.product?.command, displayName: status.product?.displayName }, { command: "nmr", displayName: "numaru" }, "product face");
	const numaru = (status.layers ?? []).find((layer) => layer.name === "numaru");
	equal(numaru?.state, "mounted", "numaru layer state");
	check(run.answer === "main echo: hello", `unexpected answer: ${run.answer}`);
}
