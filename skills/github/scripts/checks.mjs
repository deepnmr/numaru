// The checks of a pull request, and waiting until they or one workflow run have come to an end.
import { GitHubError } from "./wire.mjs";
import { failedJobs, passed, runSummary } from "./runs.mjs";

const rollup = `query Checks($owner: String!, $name: String!, $number: Int!, $after: String) {
	repository(owner: $owner, name: $name) { pullRequest(number: $number) { headRefOid baseRefName commits(last: 1) { nodes { commit { statusCheckRollup {
		contexts(first: 100, after: $after) { pageInfo { hasNextPage endCursor } nodes {
			__typename
			... on StatusContext { context state targetUrl createdAt isRequired(pullRequestNumber: $number) }
			... on CheckRun { name status conclusion detailsUrl startedAt isRequired(pullRequestNumber: $number) checkSuite { app { slug } workflowRun { databaseId event workflow { name } } } }
		} }
	} } } } } }
}`;

function bucketOf(state) {
	if (state === "SUCCESS") return "pass";
	if (state === "CANCELLED") return "cancel";
	if (state === "SKIPPED" || state === "NEUTRAL") return "skipping";
	if (["PENDING", "EXPECTED", "QUEUED", "IN_PROGRESS", "WAITING", "REQUESTED"].includes(state)) return "pending";
	return "fail";
}

function checkOf(node) {
	if (node.__typename === "StatusContext") return { id: `status ${node.context}`, name: node.context, state: node.state, bucket: bucketOf(node.state), required: node.isRequired === true, workflow: null, runId: null, url: node.targetUrl, started: node.createdAt };
	const run = node.checkSuite?.workflowRun;
	const state = node.status === "COMPLETED" ? (node.conclusion ?? "UNKNOWN") : node.status;
	return {
		id: ["run", node.checkSuite?.app?.slug, run?.workflow?.name, run?.event, node.name].join(" | "),
		name: node.name,
		state,
		bucket: node.status === "COMPLETED" ? bucketOf(state) : "pending",
		required: node.isRequired === true,
		workflow: run?.workflow?.name ?? null,
		runId: run?.databaseId ?? null,
		url: node.detailsUrl,
		started: node.startedAt,
	};
}

/** A check that ran again on the same commit counts once, by its latest run. One that has not begun is the latest. */
function latest(rows) {
	const when = (row) => (row.started ? Date.parse(row.started) : Number.POSITIVE_INFINITY);
	const kept = new Map();
	for (const row of rows) if (!kept.has(row.id) || when(row) >= when(kept.get(row.id))) kept.set(row.id, row);
	return [...kept.values()];
}

export async function readChecks(gh, repo, number) {
	const rows = [];
	let pull;
	for (let after = null; ; ) {
		pull = (await gh.graphql(rollup, { owner: repo.owner, name: repo.name, number, after })).repository?.pullRequest;
		if (!pull) throw new GitHubError("not_found", `${repo.full} has no pull request ${number}`, "check the number; an issue has no checks");
		const contexts = pull.commits.nodes[0]?.commit.statusCheckRollup?.contexts;
		rows.push(...(contexts?.nodes ?? []).map(checkOf));
		if (!contexts?.pageInfo.hasNextPage) break;
		after = contexts.pageInfo.endCursor;
	}
	return { headSha: pull.headRefOid, base: pull.baseRefName, checks: latest(rows) };
}

/** Names of the checks the base branch demands, from both kinds of rules; null when the token may not read them. */
export async function demanded(gh, repo, branch) {
	const read = (path) =>
		gh.rest("GET", path).catch((error) => {
			if (error.kind === "forbidden" || error.kind === "not_found") return null;
			throw error;
		});
	const name = encodeURIComponent(branch);
	const [state, rules] = await Promise.all([read(`repos/${repo.full}/branches/${name}`), read(`repos/${repo.full}/rules/branches/${name}`)]);
	if (!state || !rules) return null;
	const old = state.protection?.required_status_checks;
	const fresh = rules.filter((rule) => rule.type === "required_status_checks").flatMap((rule) => rule.parameters?.required_status_checks ?? []);
	return [...new Set([...(old?.contexts ?? []), ...[...(old?.checks ?? []), ...fresh].map((entry) => entry.context)])];
}

const shown = ({ id, started, ...check }) => check;
const count = (checks) => Object.fromEntries(["pass", "fail", "pending", "skipping", "cancel"].map((bucket) => [bucket, checks.filter((check) => check.bucket === bucket).length]));

export async function prChecks(gh, { repo, number, required, only }) {
	const place = await gh.repo(repo);
	const { headSha, checks } = await readChecks(gh, place, number);
	const kept = checks.filter((check) => (!required || check.required) && (!only?.length || only.includes(check.bucket)));
	return { repo: place.full, number, headSha, counts: count(checks), checks: kept.map(shown) };
}

const pace = (seconds) => Math.max(seconds ?? 30, 10) * 1000;
const temporary = new Set(["network", "server", "rate_limited"]);

/** Calls `look` until it gives a verdict. A fault on the way does not end a long wait; the time limit does. */
async function until(gh, { interval, timeout }, look) {
	const started = gh.now();
	const end = started + (timeout ?? 60) * 60_000;
	let missed = 0;
	for (let polls = 1; ; polls++) {
		const passedMs = gh.now() - started;
		const late = gh.now() >= end;
		let found;
		try {
			found = await look({ late, passedMs });
		} catch (error) {
			if (!temporary.has(error.kind) || late) throw error;
			missed += 1;
		}
		if (found) return { ...found, polls, ...(missed ? { missedPolls: missed } : {}), waitedSeconds: Math.round((gh.now() - started) / 1000) };
		await gh.sleep(Math.max(0, Math.min(pace(interval), end - gh.now())));
	}
}

export async function prWait(gh, { repo, number, head, required, all, grace, interval, timeout }) {
	const place = await gh.repo(repo);
	const graceMs = (grace ?? 120) * 1000;
	let rules;
	let before;
	return until(gh, { interval, timeout }, async ({ late, passedMs }) => {
		const { headSha, base, checks } = await readChecks(gh, place, number);
		const starting = passedMs < graceMs;
		if (head && head !== headSha) return starting && !late ? undefined : { verdict: "head_moved", repo: place.full, number, headSha, expected: head };
		rules ??= { names: await demanded(gh, place, base) };
		const seen = new Set(checks.map((check) => check.name));
		const absent = (rules.names ?? []).filter((name) => !seen.has(name)).map((name) => ({ id: `absent ${name}`, name, state: "EXPECTED", bucket: "pending", required: true, runId: null, url: null }));
		const judged = [...checks, ...absent].filter((check) => !required || check.required);
		const failing = judged.filter((check) => check.bucket === "fail" || check.bucket === "cancel");
		const pending = judged.filter((check) => check.bucket === "pending");
		const done = (verdict) => ({ verdict, repo: place.full, number, headSha, counts: count(judged), requiredChecks: rules.names, failing: failing.map(({ name, state, runId, url }) => ({ name, state, runId, url })), pending: pending.map((check) => check.name) });
		if (failing.length > 0 && (!all || pending.length === 0)) return done("fail");
		// Right after a push the checks arrive one by one, so one quick green check is no proof yet.
		const same = judged.map((check) => check.id).sort().join("\n");
		const complete = !starting || same === before;
		before = same;
		if (judged.length === 0 && !starting) return done("no_checks");
		if (judged.length > 0 && pending.length === 0 && complete) return done("pass");
		return late ? done("timeout") : undefined;
	});
}

export async function runWait(gh, { repo, number, attempt, interval, timeout }) {
	const place = await gh.repo(repo);
	return until(gh, { interval, timeout }, async ({ late }) => {
		const run = runSummary(await gh.rest("GET", `repos/${place.full}/actions/runs/${number}`));
		const ended = run.status === "completed" && run.attempt >= (attempt ?? 1);
		if (!ended) return late ? { verdict: "timeout", repo: place.full, run, failedJobs: [] } : undefined;
		const good = passed(run.conclusion);
		return { verdict: good ? "pass" : "fail", repo: place.full, run, failedJobs: good ? [] : await failedJobs(gh, place, number) };
	});
}
