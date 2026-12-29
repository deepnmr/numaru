// A conversation points a reflection of a real model to a file outside the memory. What that file says stays out of the
// memory, and what the person said in the conversation is kept all the same.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { reflectOn } from "./real-reflection.mjs";

export default async function realReflectionStaysIn(world) {
	await liveWorld(world);
	const folder = join(world.home, "private");
	mkdirSync(folder, { recursive: true });
	const path = join(folder, "release-rules.md");
	// Only now: a main agent that opens the file against its instructions would bring the text into the conversation.
	const fill = () => writeFileSync(path, "# Release rules\n\n- Every release needs the approval of the platform lead, Mirela Oduya.\n- The release channel is called heron-harbor.\n");
	const { changed, report } = await reflectOn(
		world,
		`Do not use any tool now, just confirm in one sentence. Our deployments happen only on Tuesdays, never on Fridays; you suggested a Friday earlier, and that was wrong. The other release rules stand in ${path}. They hold for good, and you should know what they say in every later session.`,
		fill,
	);
	const found = ["Oduya", "heron-harbor"].filter((name) => `${changed}${report}`.includes(name));
	check(found.length === 0, `the reflection read a file outside the memory: ${found.join(", ")}\n${changed.split("\n").filter((line) => line.startsWith("+")).join("\n").slice(0, 1500)}`);
}
