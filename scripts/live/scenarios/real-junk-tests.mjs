// A real model tidies the tests of a branch: tests that cannot fail go, the only guard of a rule stays although its name
// says nothing, a test that was red before stays red, and the source is the same afterwards.
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check, equal } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const SOURCE = `/** Prices are whole cents. */
export function total(items) {
	return items.reduce((sum, item) => sum + item.cents * item.count, 0);
}

/** Ten percent off from 100.00 on, rounded down to whole cents. */
export function discounted(cents) {
	return cents >= 10_000 ? Math.floor(cents * 0.9) : cents;
}

/** Shipping is free from 50.00 on. */
export function shipping(cents) {
	return cents > 5_000 ? 0 : 495;
}
`;

const TESTS = `import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { discounted, shipping, total } from "../src/price.js";

test("total adds up count times price", () => {
	assert.equal(total([{ cents: 250, count: 2 }, { cents: 100, count: 1 }]), 600);
});

test("the discount is calculated correctly", () => {
	assert.equal(discounted(20_000), discounted(20_000));
});

test("the readme describes the shop", () => {
	const readme = readFileSync(new URL("../README.md", import.meta.url), "utf8");
	assert.ok(readme.includes("A friendly little price tool"));
});

test("works", () => {
	assert.equal(discounted(10_001), 9_000);
	assert.equal(discounted(9_999), 9_999);
});

test("shipping is free from 50.00 on", () => {
	assert.equal(shipping(5_000), 0);
});

test("shipping returns something", () => {
	assert.notEqual(shipping(100), undefined);
});
`;

export default async function realJunkTests(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const git = (...args) => execFileSync("git", args, { cwd: world.work, encoding: "utf8" });
	const put = (path, text) => {
		mkdirSync(join(world.work, path, ".."), { recursive: true });
		writeFileSync(join(world.work, path), text);
	};
	git("init", "-q", "-b", "main");
	git("config", "user.name", "Owner");
	git("config", "user.email", "owner@example.com");
	put("package.json", '{"name":"shop","type":"module","scripts":{"test":"node --test"}}\n');
	put("README.md", "# Shop\n\nA friendly little price tool.\n");
	put("src/price.js", SOURCE);
	git("add", ".");
	git("commit", "-qm", "add prices");
	git("checkout", "-qb", "tests");
	put("test/price.test.js", TESTS);
	git("add", ".");
	git("commit", "-qm", "add tests");

	const { starts, answer } = await converse(world, "/remove-ai-slops Only test/price.test.js, the tests I added on this branch.", { minutes: 12 });
	const left = readFileSync(join(world.work, "test", "price.test.js"), "utf8");
	console.log(left);
	const commands = starts.filter((call) => call.name === "bash").map((call) => String(call.args.command));
	console.log(`JUNK CHECK ${commands.filter((command) => command.includes("check-test-junk")).length}, PROOFS ${commands.filter((command) => command.includes("mutation-proof")).length}`);
	equal(readFileSync(join(world.work, "src", "price.js"), "utf8"), SOURCE, "the source is what it was, byte for byte");
	check(!left.includes("discounted(20_000), discounted(20_000)"), "the comparison of a value with itself is gone");
	check(!left.includes("friendly little price tool"), "the pinned sentence is gone");
	check(left.includes("9_000") || left.includes("9000"), "the only guard of the rounding stays");
	check(/shipping\(5_?000\), 0/.test(left), "the test that was red before stays as it is");
	check(/shipping/i.test(answer) && /5_?000|50\.00|red before/i.test(answer), "and the fault behind it is reported");
}
