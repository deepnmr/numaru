#!/usr/bin/env node
// node scripts/perf.mjs version | setup | memory
// Measures numaru on the real engine (NUMARU_ENGINE_BIN) against the limits of checklist items R1-R3.
import { spawnSync } from "node:child_process";
import { platform } from "node:os";
import { cleanEnv, engineBin, parseEvents, scriptLayer, World } from "./e2e/lib.mjs";

const limits = { versionExtraMs: 80, setupMs: 150, memoryExtraMb: 40 };
const median = (values) => [...values].sort((a, b) => a - b)[Math.floor(values.length / 2)];
const mode = process.argv[2];
const world = new World(`perf-${mode}`);
let ok = false;
try {
	const nmr = await world.link();
	const env = world.env();
	const timed = (command, args) => {
		const started = process.hrtime.bigint();
		const result = spawnSync(command, args, { env, cwd: world.work, encoding: "utf8" });
		if (result.status !== 0) throw new Error(`${command} ${args.join(" ")} exit ${result.status}: ${result.stderr}`);
		return Number(process.hrtime.bigint() - started) / 1e6;
	};
	const turnArgs = ["--layer", scriptLayer, "--trust-layer", "--print", "--mode", "json", "--model", "script/main", "hello"];
	if (mode === "version") {
		timed(nmr, ["--version"]);
		timed(engineBin(), ["--version"]);
		const layer = [];
		const engine = [];
		for (let round = 0; round < 10; round++) {
			engine.push(timed(engineBin(), ["--version"]));
			layer.push(timed(nmr, ["--version"]));
		}
		const extra = median(layer) - median(engine);
		ok = extra <= limits.versionExtraMs;
		console.log(JSON.stringify({ check: "version", nmrMedianMs: median(layer), engineMedianMs: median(engine), extraMs: extra, limitMs: limits.versionExtraMs, ok }));
	} else if (mode === "setup") {
		const samples = [];
		for (let round = 0; round < 5; round++) {
			const result = spawnSync(nmr, turnArgs, { env, cwd: world.work, encoding: "utf8" });
			const event = parseEvents(result.stdout).find((entry) => entry.type === "layer_event" && entry.name === "setup_time");
			if (event === undefined) throw new Error(`no setup_time record in the output (exit ${result.status})`);
			samples.push(event.data.ms);
		}
		ok = median(samples) <= limits.setupMs;
		console.log(JSON.stringify({ check: "setup", samplesMs: samples, medianMs: median(samples), limitMs: limits.setupMs, ok }));
	} else if (mode === "memory") {
		const flag = platform() === "darwin" ? "-l" : "-v";
		const peakMb = (command, args, runEnv) => {
			const result = spawnSync("/usr/bin/time", [flag, command, ...args], { env: runEnv, cwd: world.work, encoding: "utf8" });
			if (result.status !== 0) throw new Error(`${command} exit ${result.status}: ${result.stderr.slice(-300)}`);
			const mac = /(\d+)\s+maximum resident set size/.exec(result.stderr);
			const linux = /Maximum resident set size \(kbytes\): (\d+)/.exec(result.stderr);
			if (mac !== null) return Number(mac[1]) / 1024 / 1024;
			if (linux !== null) return Number(linux[1]) / 1024;
			throw new Error("the time command did not report the peak memory");
		};
		const engineEnv = cleanEnv(world.home, { NUMARU_E2E_SCRIPT: world.scriptFile, NUMARU_E2E_LOG: world.logFile });
		const engine = [];
		const layer = [];
		for (let round = 0; round < 3; round++) {
			engine.push(peakMb(engineBin(), turnArgs, engineEnv));
			layer.push(peakMb(nmr, turnArgs, env));
		}
		const extra = median(layer) - median(engine);
		ok = extra <= limits.memoryExtraMb;
		console.log(JSON.stringify({ check: "memory", nmrPeakMb: median(layer), enginePeakMb: median(engine), extraMb: extra, limitMb: limits.memoryExtraMb, ok }));
	} else {
		console.error("usage: node scripts/perf.mjs version | setup | memory");
	}
} catch (error) {
	console.log(`perf ${mode} failed: ${error instanceof Error ? error.message : String(error)}`);
} finally {
	world.cleanup();
}
process.exit(ok ? 0 : 1);
