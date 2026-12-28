import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";

export default async function modelsSyncReal(world) {
	await liveWorld(world);
	const listed = await world.nmr(["--list-models"]);
	check(listed.code === 0, `--list-models exit ${listed.code}: ${listed.stderr.slice(-300)}`);
	const lines = (listed.stdout + listed.stderr).split("\n").filter((line) => line.includes("opencodex"));
	check(lines.length >= 1, `opencodex models listed: ${lines.length}`);
	console.log(`opencodex models listed: ${lines.length}`);
}
