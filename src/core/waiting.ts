import type { FeatureModule } from "../contract.ts";
import type { WaitingService } from "../services.ts";

/** Counts what the session is waiting for, so that nothing nudges it while work is still in flight. */
export function createWaiting(): WaitingService {
	const counters = new Map<string, () => number>();
	return {
		register(name, count) {
			if (counters.has(name)) throw new Error(`waiting counter "${name}" is already registered`);
			counters.set(name, count);
		},
		pending() {
			const by: Record<string, number> = {};
			let total = 0;
			for (const [name, count] of counters) {
				const value = Math.max(0, Math.trunc(count()));
				if (value > 0) by[name] = value;
				total += value;
			}
			return { total, by };
		},
	};
}

export const waiting: FeatureModule = {
	name: "waiting",
	setup(_api, shared) {
		shared.provide("waiting", createWaiting());
	},
};
