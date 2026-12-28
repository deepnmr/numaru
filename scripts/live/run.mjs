#!/usr/bin/env node
// node scripts/live/run.mjs <scenario>... | --all | --list
// Scenarios in scripts/live/scenarios need what an offline run does not have: a real model through a running
// opencodex proxy, or the real network. They are run on purpose, never as part of the unit suite.
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

process.env.NUMARU_SCENARIO_DIR = join(dirname(fileURLToPath(import.meta.url)), "scenarios");
await import("../e2e/run.mjs");
