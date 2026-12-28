import type { Api } from "./contract.ts";
import { features, publishedServices } from "./features.ts";
import { publishedApi, setupFeatures } from "./shared.ts";

export default function setup(api: Api): void {
	const started = performance.now();
	const shared = setupFeatures(api, features);
	api.expose(publishedApi(shared, publishedServices, api.layer.version));
	const setupMs = Math.round((performance.now() - started) * 100) / 100;
	// Reported once per session so that startup cost can be measured from outside (scripts/perf.mjs).
	api.on("session_start", () => {
		api.emit("setup_time", { ms: setupMs, features: features.length });
	});
}
