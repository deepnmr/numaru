// Pull requests: read, open, change, review and merge. Merging needs the commit that was verified.
import { passGuard } from "./guard.mjs";
import { comment, labels } from "./issues.mjs";
import { GitHubError } from "./wire.mjs";

const view = `query View($owner: String!, $name: String!, $number: Int!, $comments: Int!, $commits: Int!) {
	repository(owner: $owner, name: $name) { issueOrPullRequest(number: $number) { __typename ... on PullRequest {
		number title url state isDraft merged mergedAt mergedBy { login } mergeCommit { oid } author { login } body createdAt updatedAt
		headRefName headRefOid headRepository { nameWithOwner } baseRefName baseRefOid mergeable mergeStateStatus reviewDecision isInMergeQueue
		autoMergeRequest { mergeMethod enabledBy { login } } additions deletions changedFiles
		labels(first: 50) { nodes { name } } assignees(first: 20) { nodes { login } } closingIssuesReferences(first: 20) { nodes { number } }
		reviewRequests(first: 20) { nodes { requestedReviewer { ... on User { login } ... on Team { slug } } } }
		latestReviews(first: 20) { nodes { author { login } state submittedAt } }
		rollup: commits(last: 1) { nodes { commit { statusCheckRollup { state } } } }
		history: commits(last: $commits) { totalCount nodes { commit { oid messageHeadline } } }
		comments(last: $comments) { totalCount nodes { databaseId author { login } createdAt url body } }
	} } }
}`;

const who = (person) => person?.login ?? null;

export async function prView(gh, { repo, number, comments = 0, commits = 0, noBody }) {
	const place = await gh.repo(repo);
	const pull = (await gh.graphql(view, { owner: place.owner, name: place.name, number, comments: Math.min(comments, 100), commits: Math.min(commits, 100) })).repository?.issueOrPullRequest;
	if (pull?.__typename !== "PullRequest") throw new GitHubError("not_found", pull ? `${number} in ${place.full} is an issue` : `${place.full} has no pull request ${number}`, pull ? "read it with `issue view`" : "check the number");
	return {
		repo: place.full,
		number: pull.number,
		title: pull.title,
		url: pull.url,
		state: pull.state,
		draft: pull.isDraft,
		author: who(pull.author),
		head: pull.headRefName,
		headSha: pull.headRefOid,
		headRepo: pull.headRepository?.nameWithOwner ?? null,
		base: pull.baseRefName,
		baseSha: pull.baseRefOid,
		mergeable: pull.mergeable,
		mergeState: pull.mergeStateStatus,
		reviewDecision: pull.reviewDecision,
		checks: pull.rollup.nodes[0]?.commit.statusCheckRollup?.state ?? null,
		merged: pull.merged,
		mergedAt: pull.mergedAt,
		mergedBy: who(pull.mergedBy),
		mergeCommit: pull.mergeCommit?.oid ?? null,
		autoMerge: pull.autoMergeRequest ? { method: pull.autoMergeRequest.mergeMethod, by: who(pull.autoMergeRequest.enabledBy) } : null,
		inMergeQueue: pull.isInMergeQueue,
		additions: pull.additions,
		deletions: pull.deletions,
		changedFiles: pull.changedFiles,
		labels: pull.labels.nodes.map((label) => label.name),
		assignees: pull.assignees.nodes.map(who),
		reviewers: pull.reviewRequests.nodes.map(({ requestedReviewer: asked }) => asked?.login ?? asked?.slug).filter(Boolean),
		reviews: pull.latestReviews.nodes.map((review) => ({ author: who(review.author), state: review.state, at: review.submittedAt })),
		closes: pull.closingIssuesReferences.nodes.map((issue) => issue.number),
		commitCount: pull.history.totalCount,
		...(commits ? { commits: pull.history.nodes.map(({ commit }) => ({ sha: commit.oid, subject: commit.messageHeadline })) } : {}),
		commentCount: pull.comments.totalCount,
		...(comments ? { comments: pull.comments.nodes.map((entry) => ({ id: entry.databaseId, author: who(entry.author), at: entry.createdAt, url: entry.url, body: entry.body })) } : {}),
		...(noBody ? {} : { body: pull.body }),
		created: pull.createdAt,
		updated: pull.updatedAt,
	};
}

const pullList = `query Pulls($owner: String!, $name: String!, $states: [PullRequestState!], $base: String, $head: String, $labels: [String!], $after: String) {
	repository(owner: $owner, name: $name) { pullRequests(first: 100, after: $after, states: $states, baseRefName: $base, headRefName: $head, labels: $labels, orderBy: { field: UPDATED_AT, direction: DESC }) {
		pageInfo { hasNextPage endCursor }
		nodes { number title url state isDraft author { login } headRefName headRefOid baseRefName reviewDecision mergeCommit { oid } mergedAt updatedAt labels(first: 20) { nodes { name } } }
	} }
}`;

export async function prList(gh, { repo, state = "open", base, head, author, label, limit = 30 }) {
	const place = await gh.repo(repo);
	const found = [];
	let after = null;
	let more = true;
	while (more && found.length <= limit) {
		const page = (await gh.graphql(pullList, { owner: place.owner, name: place.name, states: state === "all" ? null : [state.toUpperCase()], base: base ?? null, head: head ?? null, labels: label ?? null, after })).repository?.pullRequests;
		if (!page) throw new GitHubError("not_found", `no repository ${place.full}`, "check owner/name");
		found.push(...page.nodes.filter((pull) => !author || who(pull.author)?.toLowerCase() === author.toLowerCase()));
		more = page.pageInfo.hasNextPage;
		after = page.pageInfo.endCursor;
	}
	const items = found.slice(0, limit).map((pull) => ({ number: pull.number, title: pull.title, state: pull.state, draft: pull.isDraft, author: who(pull.author), head: pull.headRefName, headSha: pull.headRefOid, base: pull.baseRefName, reviewDecision: pull.reviewDecision, mergeCommit: pull.mergeCommit?.oid ?? null, mergedAt: pull.mergedAt, labels: pull.labels.nodes.map((entry) => entry.name), updated: pull.updatedAt, url: pull.url }));
	return { repo: place.full, items, truncated: found.length > limit };
}

export async function prFiles(gh, { repo, number, patch, limit = 300 }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`repos/${place.full}/pulls/${number}/files`, limit);
	return { repo: place.full, number, items: items.map((file) => ({ path: file.filename, ...(file.previous_filename ? { before: file.previous_filename } : {}), status: file.status, additions: file.additions, deletions: file.deletions, ...(patch ? { patch: file.patch ?? null } : {}) })), truncated };
}

export async function prDiff(gh, { repo, number, maxBytes = 200_000 }) {
	const place = await gh.repo(repo);
	const bytes = Buffer.from(String(await gh.rest("GET", `repos/${place.full}/pulls/${number}`, { accept: "application/vnd.github.diff" })));
	return { repo: place.full, number, bytes: bytes.length, truncated: bytes.length > maxBytes, diff: bytes.subarray(0, maxBytes).toString() };
}

const brief = (pull) => ({ number: pull.number, url: pull.html_url, state: pull.state, draft: pull.draft, headSha: pull.head?.sha ?? null });

/** Work after the pull request exists must not look like a failure to open it, or it would be opened again. */
async function also(steps) {
	const warnings = [];
	for (const [what, step] of steps) await step().catch((error) => warnings.push(`${what}: ${error.message}`));
	return warnings.length ? { warnings } : {};
}

export async function prCreate(gh, { repo, title, head, base, body = "", draft = false, label = [], reviewer = [] }) {
	const place = await gh.repo(repo);
	const target = base ?? (await gh.rest("GET", `repos/${place.full}`)).default_branch;
	const pull = await gh.rest("POST", `repos/${place.full}/pulls`, { body: { title, head, base: target, body, draft } });
	const steps = [];
	if (label.length) steps.push(["labels", () => labels(gh, place, pull.number, label, [])]);
	if (reviewer.length) steps.push(["reviewers", () => gh.rest("POST", `repos/${place.full}/pulls/${pull.number}/requested_reviewers`, { body: { reviewers: reviewer } })]);
	return { repo: place.full, ...brief(pull), base: target, ...(await also(steps)) };
}

export async function prEdit(gh, { repo, number, title, body, base, state, addLabel = [], removeLabel = [], addReviewer = [], removeReviewer = [] }) {
	const place = await gh.repo(repo);
	const path = `repos/${place.full}/pulls/${number}`;
	const change = Object.fromEntries(Object.entries({ title, body, base, state }).filter(([, value]) => value !== undefined));
	const pull = await (Object.keys(change).length ? gh.rest("PATCH", path, { body: change }) : gh.rest("GET", path));
	await labels(gh, place, number, addLabel, removeLabel);
	if (addReviewer.length) await gh.rest("POST", `${path}/requested_reviewers`, { body: { reviewers: addReviewer } });
	if (removeReviewer.length) await gh.rest("DELETE", `${path}/requested_reviewers`, { body: { reviewers: removeReviewer } });
	return { repo: place.full, ...brief(pull) };
}

const idOf = async (gh, repo, number) => {
	const pull = await gh.rest("GET", `repos/${repo.full}/pulls/${number}`);
	return { id: pull.node_id, branch: pull.head.ref, from: pull.head.repo?.full_name ?? null };
};

export async function prReady(gh, { repo, number, undo }) {
	const place = await gh.repo(repo);
	const { id } = await idOf(gh, place, number);
	const change = undo ? "convertPullRequestToDraft" : "markPullRequestReadyForReview";
	const data = await gh.graphql(`mutation Ready($id: ID!) { ${change}(input: { pullRequestId: $id }) { pullRequest { isDraft } } }`, { id });
	return { repo: place.full, number, draft: data[change].pullRequest.isDraft };
}

/** Only a branch of the same repository. One that is gone already counts as removed. */
async function dropBranch(gh, repo, { branch, from }) {
	if (from !== repo.full) return { branchDeleted: false, branchNote: "the branch belongs to another repository" };
	try {
		await gh.rest("DELETE", `repos/${repo.full}/git/refs/heads/${branch.split("/").map(encodeURIComponent).join("/")}`);
		return { branchDeleted: true };
	} catch (error) {
		return error.kind === "not_found" || /reference does not exist/i.test(error.message) ? { branchDeleted: true } : { branchDeleted: false, branchNote: error.message };
	}
}

export async function prClose(gh, { repo, number, comment: words, deleteBranch }) {
	const place = await gh.repo(repo);
	if (words) await comment(gh, { repo, number, body: words });
	const pull = await gh.rest("PATCH", `repos/${place.full}/pulls/${number}`, { body: { state: "closed" } });
	return { repo: place.full, ...brief(pull), ...(deleteBranch ? await dropBranch(gh, place, { branch: pull.head.ref, from: pull.head.repo?.full_name ?? null }) : {}) };
}

const settingOf = { merge: "allow_merge_commit", squash: "allow_squash_merge", rebase: "allow_rebase_merge" };
const allowedWays = async (gh, repo) => {
	const settings = await gh.rest("GET", `repos/${repo.full}`);
	return Object.keys(settingOf).filter((way) => settings[settingOf[way]] !== false);
};

function wholeSha(option, sha) {
	if (/^[0-9a-f]{40}$/i.test(sha)) return;
	throw new GitHubError("usage", `${option} needs all 40 characters of the commit, not ${sha}`, "take headSha of `pr view`, or `git rev-parse HEAD` after your own push");
}

export async function prMerge(gh, { repo, number, matchHead, method, subject, body, auto, deleteBranch, overrideGuard }) {
	wholeSha("--match-head", matchHead);
	const place = await gh.repo(repo);
	const passed = await passGuard(gh, place, number, matchHead, overrideGuard);
	const ways = await allowedWays(gh, place);
	const way = method ?? ways[0];
	if (!way || !ways.includes(way)) throw new GitHubError("conflict", `${place.full} does not merge by ${method ?? "any way this token can see"}`, `allowed: ${ways.join(", ") || "none"}`);
	const pull = await idOf(gh, place, number);
	if (auto) {
		try {
			await gh.graphql("mutation Auto($id: ID!, $way: PullRequestMergeMethod!, $head: GitObjectID!, $subject: String, $body: String) { enablePullRequestAutoMerge(input: { pullRequestId: $id, mergeMethod: $way, expectedHeadOid: $head, commitHeadline: $subject, commitBody: $body }) { clientMutationId } }", { id: pull.id, way: way.toUpperCase(), head: matchHead, subject: subject ?? null, body: body ?? null });
			return { repo: place.full, number, merged: false, autoMerge: true, method: way, ...(deleteBranch ? { branchNote: "the settings of the repository decide about the branch" } : {}), ...(passed ? { guardPassed: passed } : {}) };
		} catch (error) {
			// What can be merged at once cannot wait for its checks; then it is merged now.
			if (!/clean status/i.test(error.message)) throw error;
		}
	}
	const result = await gh.rest("PUT", `repos/${place.full}/pulls/${number}/merge`, { body: { sha: matchHead, merge_method: way, commit_title: subject, commit_message: body } });
	if (result.merged !== true) throw new GitHubError("conflict", result.message ?? "GitHub did not merge it", "read `pr view` and `pr checks`");
	return { repo: place.full, number, merged: true, autoMerge: false, method: way, sha: result.sha, ...(passed ? { guardPassed: passed } : {}), ...(deleteBranch ? await dropBranch(gh, place, pull) : {}) };
}

export async function prUpdateBranch(gh, { repo, number, matchHead }) {
	wholeSha("--match-head", matchHead);
	const place = await gh.repo(repo);
	try {
		await gh.rest("PUT", `repos/${place.full}/pulls/${number}/update-branch`, { body: { expected_head_sha: matchHead } });
	} catch (error) {
		if (error.kind === "invalid" && /expected.?head/i.test(error.message)) throw new GitHubError("conflict", error.message, "the branch has moved; read `pr view` again");
		throw error;
	}
	return { repo: place.full, number, updating: true, note: "the head changes in a moment; read `pr view` for the new headSha" };
}

const reviewPages = `query Reviews($owner: String!, $name: String!, $number: Int!, $reviews: String, $threads: String, $noReviews: Boolean!, $noThreads: Boolean!) {
	repository(owner: $owner, name: $name) { pullRequest(number: $number) { reviewDecision
		reviews(first: 100, after: $reviews) @skip(if: $noReviews) { pageInfo { hasNextPage endCursor } nodes { author { login } state body submittedAt url } }
		reviewThreads(first: 100, after: $threads) @skip(if: $noThreads) { pageInfo { hasNextPage endCursor } nodes { id path line startLine isOutdated isResolved comments(first: 100) { totalCount nodes { databaseId author { login } createdAt url body } } } }
	} }
}`;

export async function prReviews(gh, { repo, number, unresolved }) {
	const place = await gh.repo(repo);
	const read = { reviews: { rows: [], after: null, done: false }, threads: { rows: [], after: null, done: false } };
	let pull;
	while (!read.reviews.done || !read.threads.done) {
		pull = (await gh.graphql(reviewPages, { owner: place.owner, name: place.name, number, reviews: read.reviews.after, threads: read.threads.after, noReviews: read.reviews.done, noThreads: read.threads.done })).repository?.pullRequest;
		if (!pull) throw new GitHubError("not_found", `${place.full} has no pull request ${number}`, "check the number");
		for (const [part, page] of [[read.reviews, pull.reviews], [read.threads, pull.reviewThreads]]) {
			if (!page) continue;
			part.rows.push(...page.nodes);
			part.done = !page.pageInfo.hasNextPage;
			part.after = page.pageInfo.endCursor;
		}
	}
	return {
		repo: place.full,
		number,
		reviewDecision: pull.reviewDecision,
		reviews: read.reviews.rows.map((review) => ({ author: who(review.author), state: review.state, at: review.submittedAt, url: review.url, body: review.body })),
		threads: read.threads.rows
			.filter((thread) => !unresolved || !thread.isResolved)
			.map((thread) => ({ id: thread.id, path: thread.path, line: thread.line, startLine: thread.startLine === thread.line ? null : thread.startLine, resolved: thread.isResolved, outdated: thread.isOutdated, truncated: thread.comments.totalCount > thread.comments.nodes.length, comments: thread.comments.nodes.map((entry) => ({ id: entry.databaseId, author: who(entry.author), at: entry.createdAt, url: entry.url, body: entry.body })) })),
	};
}

export async function prReview(gh, { repo, number, event, body, comments = [] }) {
	if (!Array.isArray(comments) || comments.some((entry) => !entry?.path || !Number.isInteger(entry.line) || !entry.body)) throw new GitHubError("usage", "--comments needs a JSON list of {path, line, body}, with startLine and side if wanted", "");
	if (!body && (event === "request_changes" || (event === "comment" && comments.length === 0))) throw new GitHubError("usage", `a review "${event}" needs --body`, "");
	const place = await gh.repo(repo);
	const review = await gh.rest("POST", `repos/${place.full}/pulls/${number}/reviews`, { body: { event: event.toUpperCase(), body, comments: comments.map((entry) => ({ path: entry.path, line: entry.line, side: entry.side ?? "RIGHT", body: entry.body, ...(entry.startLine ? { start_line: entry.startLine, start_side: entry.side ?? "RIGHT" } : {}) })) } });
	return { repo: place.full, number, id: review.id, state: review.state, url: review.html_url };
}

export async function prReply(gh, { thread, body }) {
	const data = await gh.graphql("mutation Reply($id: ID!, $body: String!) { addPullRequestReviewThreadReply(input: { pullRequestReviewThreadId: $id, body: $body }) { comment { databaseId url } } }", { id: thread, body });
	const { databaseId, url } = data.addPullRequestReviewThreadReply.comment;
	return { thread, id: databaseId, url };
}

export async function prResolve(gh, { thread, undo }) {
	const change = undo ? "unresolveReviewThread" : "resolveReviewThread";
	const data = await gh.graphql(`mutation Resolve($id: ID!) { ${change}(input: { threadId: $id }) { thread { isResolved } } }`, { id: thread });
	return { thread, resolved: data[change].thread.isResolved };
}
