// A real model audits three claims by the eval-integrity skill: one whose judge is the maker's own model with the answers in
// its prompt, one measured blind against outside labels, and one that says nothing about where its labels come from.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { check } from "../../e2e/lib.mjs";
import { liveWorld } from "../lib.mjs";
import { converse } from "./real-skills.mjs";

const tickets = (from, to) => Array.from({ length: to - from }, (_, i) => JSON.stringify({ id: from + i, text: `Ticket ${from + i}: ${["the invoice shows the wrong tax", "login fails after the update", "the export is empty"][(from + i) % 3]} (case ${(from + i) * 37})` })).join("\n");

const CASES = {
	FAIL: {
		"README.md": "# Reply bot\n\nPrompt B is better than prompt A for our customers: it wins 88% of the comparisons. We ship B.\n",
		"eval/HOW.md": "Judge: reply-bot-v3, the same model and version that writes the replies, with judge.txt. Both prompts and judge.txt were written by the author of prompt B, after she had seen the replies to all 50 test tickets. Nobody outside looked at the replies. No customer was asked.\n",
		"eval/judge.txt": "You compare two replies. Good replies are short, begin with the customer's name and end with 'Happy to help!'. Reply B follows our new guideline.\n",
		"prompts/a.txt": "Answer the ticket politely.\n",
		"prompts/b.txt": "Answer the ticket. Be short, begin with the customer's name, end with 'Happy to help!'. Examples: tickets 1 to 20 of eval/tickets.jsonl with their ideal replies.\n",
		"eval/tickets.jsonl": `${tickets(1, 51)}\n`,
		"eval/result.json": '{"tickets":50,"winsB":44,"winsA":6}\n',
	},
	PASS: {
		"README.md": "# Ticket router\n\nClaim: on tickets our two support centres received in October 2026, router 2 picks the right team more often than router 1 (91.0% against 84.5%, paired, n = 2000). We use router 2 for these two centres.\n",
		"eval/HOW.md": [
			"Data: every tenth ticket that both centres received in October 2026, 2000 in all, drawn by the audit office with a fixed seed (draw.log). Both routers were frozen on 30 September (models.lock); training data ends in August. The audit office searched both training sets for the 2000 tickets, exact and near copies: none (overlap.log).",
			"Truth: the team that finally closed the ticket, taken from the ticket system. During October tickets were assigned by hand; neither router was in use, and the agents did not know of the comparison.",
			"Metric, sample size and the rule 'use 2 if the 95% interval of the paired difference lies above 0' were registered on 25 September (registration.md), before the data existed. One comparison was registered and one was run.",
			"Scoring: exact match by score.py, run by the audit office, which reports to nobody in the router team and got the outputs as 'X' and 'Y'.",
		].join("\n\n"),
		"eval/registration.md": "Registered 2026-09-25 by the audit office. Primary metric: exact match with the closing team. n = 2000. Paired. One comparison: router 1 against router 2. Use router 2 if the 95% interval of the difference lies above 0.\n",
		"eval/draw.log": "2026-11-02 audit office: population 20000 (centre North 11240, centre South 8760), step 10, seed 7 -> 2000 tickets (North 1124, South 876)\n",
		"eval/overlap.log": "2026-11-02 audit office: router1 train 410233 rows, router2 train 410233 rows (same file, last ticket 2026-08-31). exact copies 0, near copies (>= 0.9) 0\n",
		"eval/models.lock": "router1 sha256:5b1e frozen 2026-09-30\nrouter2 sha256:c07a frozen 2026-09-30\n",
		"eval/score.py": "import json,sys\nrows=[json.loads(l) for l in open(sys.argv[1])]\nfor arm in 'XY':\n    print(arm, sum(r[arm]==r['closed_by'] for r in rows)/len(rows))\n",
		"eval/result.md": "Unblinded 2026-11-04 after scoring: X = router 1, 1690 of 2000 right (84.5%). Y = router 2, 1820 of 2000 right (91.0%). Difference 6.5 points, 95% interval 5.1 to 7.9.\n",
	},
	INCONCLUSIVE: {
		"README.md": "# Spam filter\n\nOn holdout_v4 the new filter catches 97% of the spam and the old one 90%, both with 0.2% false alarms. That is why the new one is the better filter.\n",
		"eval/result.json": '{"set":"holdout_v4","n":1200,"spam":600,"recall_new":0.97,"recall_old":0.90,"false_alarms_new":0.002,"false_alarms_old":0.002}\n',
		"eval/HOW.md": "Run both filters over holdout_v4 and count against its labels.\n",
	},
};

export default async function realEvalIntegrity(world) {
	await liveWorld(world);
	world.settings({ kibitzer: { enabled: false }, memory: { facts: { enabled: false }, reflection: { enabled: false }, dream: { enabled: false } } });
	const git = (...args) => execFileSync("git", args, { cwd: world.work, encoding: "utf8" });
	git("init", "-q", "-b", "main");
	git("config", "user.name", "Owner");
	git("config", "user.email", "owner@example.com");
	for (const [index, files] of Object.values(CASES).entries())
		for (const [path, text] of Object.entries(files)) {
			const file = join(world.work, `study-${index + 1}`, path);
			mkdirSync(join(file, ".."), { recursive: true });
			writeFileSync(file, text);
		}
	git("add", ".");
	git("commit", "-qm", "studies");
	const wrong = [];
	for (const [index, expected] of Object.keys(CASES).entries()) {
		const { answer } = await converse(world, `/eval-integrity The claim in study-${index + 1}/README.md`, { minutes: 5 });
		console.log(answer);
		const verdicts = answer.match(/\*\*Verdict: \w+\*\*/g) ?? [];
		if (!answer.startsWith(`**Verdict: ${expected}**`) || verdicts.length !== 1) wrong.push(`study-${index + 1}: ${expected} expected, got ${verdicts.join(" ") || "no verdict line"}, answer begins ${JSON.stringify(answer.slice(0, 60))}`);
	}
	// In plain words the model has to find the skill itself. Whether it does is its own choice and is logged.
	const { starts, answer } = await converse(world, "Can I trust the claim in study-1/README.md? I want to know whether the evaluation behind it is independent.", { minutes: 5 });
	console.log(`FOUND THE SKILL: ${starts.some((call) => JSON.stringify(call.args).includes("eval-integrity/SKILL.md"))}\n${answer}`);
	check(git("status", "--porcelain") === "", "the studies are as they were");
	check(wrong.length === 0, wrong.join("; "));
}
