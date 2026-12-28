import { readFileSync } from "node:fs";
import { check, equal } from "../lib.mjs";

export default async function resumeSameSession(world) {
	const first = await world.ask("remember MARK-7731");
	check(first.code === 0, `first run exit ${first.code}: ${first.stderr.slice(-400)}`);
	const id = first.events.find((event) => event.type === "session")?.id;
	check(typeof id === "string" && id !== "", "the first run reports its session id");

	const second = await world.ask("and again", { args: ["--session", id] });
	check(second.code === 0, `second run exit ${second.code}: ${second.stderr.slice(-400)}`);
	equal(second.events.find((event) => event.type === "session")?.id, id, "the resumed run has the same session id");

	const files = world.sessionFiles();
	equal(files.length, 1, "still one session file");
	const text = readFileSync(files[0], "utf8");
	check(text.includes("remember MARK-7731") && text.includes("and again"), "the one session file holds both conversations");
	const answers = text.split("\n").filter((line) => line.includes('"role":"assistant"'));
	equal(answers.length, 2, "the one session file holds the two answers");
	check(second.answer === "main echo: and again", `unexpected second answer: ${second.answer}`);
}
