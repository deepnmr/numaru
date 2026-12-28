import type { Api } from "./contract.ts";
import { features, memoryJobFeatures, publishedServices, workerFeatures } from "./features.ts";
import { kibitzerRole, memoryRole, workerRole } from "./core/launch.ts";
import { setupWorker } from "./kibitzer/worker.ts";
import { composeSettings, publishedApi, setupFeatures } from "./shared.ts";

export default function setup(api: Api): void {
	if (process.env[kibitzerRole] === "worker") {
		// The resident Kibitzer is this same program with five read-only tools and no other feature.
		const { schema, defaults } = composeSettings(features);
		api.settings.define(schema, defaults);
		setupWorker(api);
		return;
	}
	if (process.env[memoryRole]) {
		setupFeatures(api, memoryJobFeatures, features);
		return;
	}
	if (process.env[workerRole]) {
		setupFeatures(api, workerFeatures, features);
		return;
	}
	const started = performance.now();
	const shared = setupFeatures(api, features);
	api.expose(publishedApi(shared, publishedServices, api.layer.version));
	const setupMs = Math.round((performance.now() - started) * 100) / 100;
	// Reported once per session so that startup cost can be measured from outside (scripts/perf.mjs).
	api.on("session_start", () => {
		api.emit("setup_time", { ms: setupMs, features: features.length });
	});
}
