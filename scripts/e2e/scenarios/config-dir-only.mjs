import { readdirSync } from "node:fs";
import { check, equal } from "../lib.mjs";

export default async function configDirOnly(world) {
	equal(readdirSync(world.home), [], "the home starts empty");
	const run = await world.ask("hello");
	check(run.code === 0, `exit ${run.code}: ${run.stderr.slice(-400)}`);
	equal(readdirSync(world.home).sort(), [".numaru"], "entries directly under HOME after one conversation");
	const sessions = world.sessionFiles();
	equal(sessions.length, 1, `session files under .numaru/agent/sessions: ${sessions.join(", ")}`);
}
