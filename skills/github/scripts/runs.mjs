// Workflow runs: list, look, logs of the failed jobs, marks on lines, start, repeat, stop.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { GitHubError } from "./wire.mjs";

const bad = new Set(["failure", "timed_out", "startup_failure", "cancelled"]);
const mostJobs = 300;
export const passed = (conclusion) => ["success", "neutral", "skipped"].includes(conclusion);

export const runSummary = (run) => ({
	id: run.id,
	workflow: run.name ?? null,
	title: run.display_title ?? null,
	status: run.status,
	conclusion: run.conclusion ?? null,
	event: run.event,
	branch: run.head_branch ?? null,
	sha: run.head_sha,
	attempt: run.run_attempt ?? 1,
	created: run.created_at,
	url: run.html_url,
});

const jobSummary = (job) => ({
	id: job.id,
	name: job.name,
	status: job.status,
	conclusion: job.conclusion ?? null,
	failedSteps: (job.steps ?? []).filter((step) => bad.has(step.conclusion)).map((step) => `${step.number} ${step.name}`),
	url: job.html_url ?? null,
});

const jobsOf = (gh, repo, id, attempt) => gh.list(`repos/${repo.full}/actions/runs/${id}/${attempt ? `attempts/${attempt}/` : ""}jobs`, mostJobs, { key: "jobs", ...(attempt ? {} : { query: { filter: "latest" } }) });

export const failedJobs = async (gh, repo, id) => (await jobsOf(gh, repo, id)).items.filter((job) => bad.has(job.conclusion)).map(jobSummary);

export async function runList(gh, { repo, workflow, branch, sha, event, status, limit = 20 }) {
	const place = await gh.repo(repo);
	let path = `repos/${place.full}/actions/runs`;
	if (workflow) path = `repos/${place.full}/actions/workflows/${encodeURIComponent(await workflowId(gh, place, workflow))}/runs`;
	const { items, truncated } = await gh.list(path, limit, { key: "workflow_runs", query: { branch, head_sha: sha, event, status } });
	return { repo: place.full, items: items.map(runSummary), truncated };
}

/** A file name and a number go as they are; the name shown on the page is looked up. */
async function workflowId(gh, repo, given) {
	if (/^\d+$|\.ya?ml$/i.test(given)) return given;
	const { items } = await gh.list(`repos/${repo.full}/actions/workflows`, 500, { key: "workflows" });
	const found = items.filter((entry) => entry.name.toLowerCase() === given.toLowerCase());
	if (found.length === 1) return String(found[0].id);
	throw new GitHubError(found.length ? "usage" : "not_found", `${found.length || "no"} workflow${found.length === 1 ? "" : "s"} called ${given}`, `pass the file name: ${items.map((entry) => entry.path.split("/").at(-1)).join(", ") || "there are none"}`);
}

export async function runView(gh, { repo, number }) {
	const place = await gh.repo(repo);
	const run = runSummary(await gh.rest("GET", `repos/${place.full}/actions/runs/${number}`));
	const { items, truncated } = await jobsOf(gh, place, number);
	return { repo: place.full, ...run, jobs: items.map(jobSummary), truncated };
}

const stamp = /^\uFEFF?(\d{4}-\d\d-\d\dT[\d:.]+Z) ?/;
const colour = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*[A-Za-z]`, "g");
const second = (time) => Math.floor(Date.parse(time) / 1000);

/** The lines written while this step ran. GitHub gives step times in whole seconds, so a line of a neighbour can slip in. */
function linesOfStep(lines, job, wanted) {
	const steps = job.steps ?? [];
	const step = steps.find((entry) => (/^\d+$/.test(wanted) ? entry.number === Number(wanted) : entry.name.toLowerCase().includes(wanted.toLowerCase())));
	if (!step) throw new GitHubError("not_found", `the job has no step ${wanted}`, `its steps: ${steps.map((entry) => `${entry.number} ${entry.name}`).join(", ")}`);
	if (!step.started_at) return [];
	const [from, to] = [second(step.started_at), step.completed_at ? second(step.completed_at) : Number.POSITIVE_INFINITY];
	let within = false;
	return lines.filter((line) => {
		const time = stamp.exec(line)?.[1];
		if (time) within = second(time) >= from && second(time) <= to;
		return within;
	});
}

/** A job that was left out, or stopped before its first step, wrote nothing. */
const wrote = (job) => job.conclusion !== "skipped" && !(job.conclusion === "cancelled" && !(job.steps ?? []).some((step) => step.started_at && step.conclusion !== "skipped"));

export async function runLogs(gh, { repo, number, job, attempt, allJobs, step, grep, tail = 150, head, full, maxBytes = 200_000, output }) {
	if (!number && !job) throw new GitHubError("usage", "a run or --job is needed", "`pr checks` and `run list` give the numbers");
	let wanted;
	try {
		wanted = grep === undefined ? undefined : new RegExp(grep, "i");
	} catch (error) {
		throw new GitHubError("usage", `--grep is no regular expression: ${error.message}`, "escape [ ] ( ), for example '##\\[error\\]'");
	}
	const place = await gh.repo(repo);
	const { items, truncated } = job ? { items: [await gh.rest("GET", `repos/${place.full}/actions/jobs/${job}`)], truncated: false } : await jobsOf(gh, place, number, attempt);
	const chosen = job ? items : items.filter((entry) => wrote(entry) && (allJobs || bad.has(entry.conclusion)));
	if (chosen.length === 0) return { repo: place.full, items: [], truncated, note: items.length ? `no ${allJobs ? "job has run" : "failed job"}; jobs: ${items.map((entry) => `${entry.name} ${entry.conclusion ?? entry.status}`).join(", ")}` : "the run has no jobs: it may have failed to start, for example by a mistake in the workflow file" };
	const one = async (entry) => {
		const about = { job: entry.id, name: entry.name, conclusion: entry.conclusion ?? null };
		try {
			if (!Number.isSafeInteger(entry.id)) throw new GitHubError("invalid_response", "invalid job id");
			const text = await gh.hide(String(await gh.download(`repos/${place.full}/actions/jobs/${entry.id}/logs`)).replace(colour, ""));
			if (text.trim() === "") return { ...about, error: "empty_log: GitHub gave an empty log" };
			const all = text.trimEnd().split(/\r?\n/);
			const lines = (step ? linesOfStep(all, entry, step) : all).map((line) => line.replace(stamp, "").replace(colour, ""));
			const hits = wanted ? lines.filter((line) => wanted.test(line)) : lines;
			const cut = full ? hits : head ? hits.slice(0, head) : hits.slice(-tail);
			const bytes = Buffer.from(cut.join("\n"));
			// The end of a log says why it failed, so a text that is too long loses its beginning.
			const kept = bytes.length <= maxBytes ? bytes : head ? bytes.subarray(0, maxBytes) : bytes.subarray(-maxBytes);
			const result = { ...about, totalLines: lines.length, matching: hits.length, shown: cut.length, truncated: bytes.length > maxBytes };
			if (!output) return { ...result, lines: kept.length ? kept.toString().split("\n") : [] };
			mkdirSync(output, { recursive: true });
			const file = join(output, `${entry.id}.log`);
			writeFileSync(file, kept, { mode: 0o600, flag: "wx" });
			return { ...result, file };
		} catch (error) {
			return { ...about, error: `${error.kind ?? "error"}: ${error.message}${error.hint ? ` (${error.hint})` : ""}` };
		}
	};
	const read = [];
	for (let at = 0; at < chosen.length; at += 5) read.push(...(await Promise.all(chosen.slice(at, at + 5).map(one))));
	return { repo: place.full, items: read, truncated };
}

/** What the jobs of a run marked on lines of files. The number of a job is also the number of its check. */
export async function runAnnotations(gh, { repo, number, allJobs }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await jobsOf(gh, place, number);
	const jobs = [];
	for (const job of items.filter((entry) => allJobs || bad.has(entry.conclusion))) {
		const marks = await gh.list(`repos/${place.full}/check-runs/${job.id}/annotations`, 200);
		jobs.push({ job: job.id, name: job.name, truncated: marks.truncated, annotations: marks.items.map((mark) => ({ path: mark.path, line: mark.start_line, level: mark.annotation_level, title: mark.title ?? null, message: mark.message })) });
	}
	return { repo: place.full, items: jobs, truncated };
}

export async function runRerun(gh, { repo, number, failed }) {
	const place = await gh.repo(repo);
	const { attempt } = runSummary(await gh.rest("GET", `repos/${place.full}/actions/runs/${number}`));
	await gh.rest("POST", `repos/${place.full}/actions/runs/${number}/${failed ? "rerun-failed-jobs" : "rerun"}`);
	return { repo: place.full, id: number, started: true, nextAttempt: attempt + 1 };
}

export async function runCancel(gh, { repo, number }) {
	const place = await gh.repo(repo);
	await gh.rest("POST", `repos/${place.full}/actions/runs/${number}/cancel`);
	return { repo: place.full, id: number, cancelling: true };
}

export async function runStart(gh, { repo, workflow, ref, input = [] }) {
	const place = await gh.repo(repo);
	const inputs = Object.fromEntries(
		input.map((entry) => {
			const at = entry.indexOf("=");
			if (at < 1) throw new GitHubError("usage", `--input needs name=value, not ${entry}`, "");
			return [entry.slice(0, at), entry.slice(at + 1)];
		}),
	);
	const branch = ref ?? (await gh.rest("GET", `repos/${place.full}`)).default_branch;
	const answer = await gh.rest("POST", `repos/${place.full}/actions/workflows/${encodeURIComponent(await workflowId(gh, place, workflow))}/dispatches`, { body: { ref: branch, inputs, return_run_details: true } });
	return { repo: place.full, workflow, ref: branch, started: true, runId: answer?.workflow_run_id ?? null, ...(answer?.workflow_run_id ? {} : { note: "GitHub named no run; look for it with `run list --workflow`" }) };
}
