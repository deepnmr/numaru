// Issues, and the conversation and labels that issues and pull requests share.
import { GitHubError } from "./wire.mjs";

const summary = (issue) => ({
	number: issue.number,
	title: issue.title,
	state: issue.state,
	reason: issue.state_reason ?? null,
	author: issue.user?.login ?? null,
	labels: (issue.labels ?? []).map((label) => label.name ?? label),
	assignees: (issue.assignees ?? []).map((person) => person.login),
	comments: issue.comments,
	created: issue.created_at,
	updated: issue.updated_at,
	url: issue.html_url,
});
const remark = (entry) => ({ id: entry.id, author: entry.user?.login ?? null, at: entry.created_at, url: entry.html_url, body: entry.body ?? "" });

/** Taking away a label that is not there is no fault. */
export async function labels(gh, repo, number, add, remove) {
	const path = `repos/${repo.full}/issues/${number}/labels`;
	if (add.length) await gh.rest("POST", path, { body: { labels: add } });
	for (const name of remove)
		await gh.rest("DELETE", `${path}/${encodeURIComponent(name)}`).catch((error) => {
			if (error.kind !== "not_found") throw error;
		});
}

export async function comment(gh, { repo, number, body, edit }) {
	const place = await gh.repo(repo);
	const entry = edit ? await gh.rest("PATCH", `repos/${place.full}/issues/comments/${edit}`, { body: { body } }) : await gh.rest("POST", `repos/${place.full}/issues/${number}/comments`, { body: { body } });
	return { repo: place.full, number, id: entry.id, url: entry.html_url };
}

export async function issueComments(gh, { repo, number, since, limit = 100 }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`repos/${place.full}/issues/${number}/comments`, limit, { query: { since } });
	return { repo: place.full, number, items: items.map(remark), truncated };
}

export async function issueView(gh, { repo, number }) {
	const place = await gh.repo(repo);
	const issue = await gh.rest("GET", `repos/${place.full}/issues/${number}`);
	return { repo: place.full, ...summary(issue), isPullRequest: Boolean(issue.pull_request), body: issue.body ?? "" };
}

export async function issueList(gh, { repo, state = "open", label, assignee, author, limit = 30 }) {
	const place = await gh.repo(repo);
	// GitHub mixes pull requests into this list.
	const { items, truncated } = await gh.list(`repos/${place.full}/issues`, limit, { query: { state, labels: label?.join(","), assignee, creator: author, sort: "updated" }, keep: (issue) => !issue.pull_request });
	return { repo: place.full, items: items.map(summary), truncated };
}

export async function issueCreate(gh, { repo, title, body = "", label = [], assignee = [] }) {
	const place = await gh.repo(repo);
	return { repo: place.full, ...summary(await gh.rest("POST", `repos/${place.full}/issues`, { body: { title, body, labels: label, assignees: assignee } })) };
}

export async function issueEdit(gh, { repo, number, title, body, state, addLabel = [], removeLabel = [], addAssignee = [], removeAssignee = [] }) {
	const place = await gh.repo(repo);
	const path = `repos/${place.full}/issues/${number}`;
	const change = Object.fromEntries(Object.entries({ title, body, state }).filter(([, value]) => value !== undefined));
	if (!Object.keys(change).length && ![addLabel, removeLabel, addAssignee, removeAssignee].some((names) => names.length)) throw new GitHubError("usage", "nothing to change", "`issue edit --help` lists the options");
	if (Object.keys(change).length) await gh.rest("PATCH", path, { body: change });
	await labels(gh, place, number, addLabel, removeLabel);
	if (addAssignee.length) await gh.rest("POST", `${path}/assignees`, { body: { assignees: addAssignee } });
	if (removeAssignee.length) await gh.rest("DELETE", `${path}/assignees`, { body: { assignees: removeAssignee } });
	return { repo: place.full, ...summary(await gh.rest("GET", path)) };
}

export async function issueClose(gh, { repo, number, reason = "completed", comment: words }) {
	const place = await gh.repo(repo);
	if (words) await comment(gh, { repo, number, body: words });
	return { repo: place.full, ...summary(await gh.rest("PATCH", `repos/${place.full}/issues/${number}`, { body: { state: "closed", state_reason: reason } })) };
}
