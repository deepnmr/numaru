// Repositories and what belongs to them: settings, labels, releases, rules, searches, secrets and variables.
import { readFileSync } from "node:fs";
import { seal } from "./seal.mjs";
import { GitHubError } from "./wire.mjs";

const about = (repo) => ({
	repo: repo.full_name,
	url: repo.html_url,
	visibility: repo.visibility ?? (repo.private ? "private" : "public"),
	defaultBranch: repo.default_branch,
	description: repo.description,
	homepage: repo.homepage || null,
	topics: repo.topics ?? [],
	archived: repo.archived,
	merge: { merge: repo.allow_merge_commit, squash: repo.allow_squash_merge, rebase: repo.allow_rebase_merge, auto: repo.allow_auto_merge, deleteBranch: repo.delete_branch_on_merge },
	issues: repo.has_issues,
	wiki: repo.has_wiki,
});

export async function repoView(gh, { repo }) {
	const place = await gh.repo(repo);
	return about(await gh.rest("GET", `repos/${place.full}`));
}

export async function repoCreate(gh, { name, org, visibility = "private", description, homepage, autoInit }) {
	const body = { name, private: visibility !== "public", ...(visibility === "internal" ? { visibility } : {}), description, homepage, auto_init: autoInit === true };
	return about(await gh.rest("POST", org ? `orgs/${org}/repos` : "user/repos", { body }));
}

const ways = { merge: "allow_merge_commit", squash: "allow_squash_merge", rebase: "allow_rebase_merge" };
export async function repoEdit(gh, { repo, description, homepage, visibility, defaultBranch, allowMerge, denyMerge, autoMerge, deleteBranch, keepBranch, topics }) {
	const place = await gh.repo(repo);
	const body = { description, homepage, visibility, default_branch: defaultBranch };
	for (const way of allowMerge ?? []) body[ways[way] ?? wrong(`--allow-merge takes merge, squash or rebase, not ${way}`)] = true;
	for (const way of denyMerge ?? []) body[ways[way] ?? wrong(`--deny-merge takes merge, squash or rebase, not ${way}`)] = false;
	if (autoMerge !== undefined) body.allow_auto_merge = autoMerge === "on";
	if (deleteBranch || keepBranch) body.delete_branch_on_merge = deleteBranch === true;
	const changed = Object.values(body).some((value) => value !== undefined);
	if (!changed && topics === undefined) throw wrong("nothing to change", "see github.mjs repo edit --help");
	const after = changed ? await gh.rest("PATCH", `repos/${place.full}`, { body }) : await gh.rest("GET", `repos/${place.full}`);
	if (topics !== undefined) after.topics = (await gh.rest("PUT", `repos/${place.full}/topics`, { body: { names: topics } })).names;
	return about(after);
}

/** Deleting cannot be undone; the name has to be written out a second time. */
export async function repoDelete(gh, { repo, confirm }) {
	const place = await gh.repo(repo);
	if (confirm !== place.full) throw wrong(`--confirm must repeat ${place.full} exactly`, "delete only a repository the user named for deletion");
	await gh.rest("DELETE", `repos/${place.full}`);
	return { repo: place.full, deleted: true };
}

const wrong = (message, hint = "") => {
	throw new GitHubError("usage", message, hint);
};

const label = (entry) => ({ name: entry.name, color: entry.color, description: entry.description });
export async function labelList(gh, { repo, limit = 300 }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`repos/${place.full}/labels`, limit);
	return { repo: place.full, items: items.map(label), truncated };
}
export async function labelCreate(gh, { repo, name, color = "ededed", description }) {
	const place = await gh.repo(repo);
	if (!/^[0-9a-f]{6}$/i.test(color)) wrong("--color takes six hex digits such as d73a4a");
	return label(await gh.rest("POST", `repos/${place.full}/labels`, { body: { name, color, description } }));
}
export async function labelDelete(gh, { repo, name }) {
	const place = await gh.repo(repo);
	await gh.rest("DELETE", `repos/${place.full}/labels/${encodeURIComponent(name)}`);
	return { repo: place.full, name, deleted: true };
}

const release = (entry) => ({ id: entry.id, tag: entry.tag_name, name: entry.name, draft: entry.draft, prerelease: entry.prerelease, target: entry.target_commitish, url: entry.html_url, at: entry.published_at ?? entry.created_at, assets: (entry.assets ?? []).map((asset) => ({ name: asset.name, size: asset.size, url: asset.browser_download_url })), body: entry.body });
export async function releaseList(gh, { repo, limit = 30 }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`repos/${place.full}/releases`, limit);
	return { repo: place.full, items: items.map(({ body, ...rest }) => rest).map(release), truncated };
}
export async function releaseView(gh, { repo, tag }) {
	const place = await gh.repo(repo);
	return release(await gh.rest("GET", tag === "latest" ? `repos/${place.full}/releases/latest` : `repos/${place.full}/releases/tags/${encodeURIComponent(tag)}`));
}
export async function releaseCreate(gh, { repo, tag, title, notes, target, draft, prerelease, generateNotes }) {
	const place = await gh.repo(repo);
	return release(await gh.rest("POST", `repos/${place.full}/releases`, { body: { tag_name: tag, name: title, body: notes, target_commitish: target, draft: draft === true, prerelease: prerelease === true, generate_release_notes: generateNotes === true } }));
}

const rules = (entry) => ({ id: entry.id, name: entry.name, target: entry.target, enforcement: entry.enforcement, conditions: entry.conditions, rules: entry.rules, bypass: entry.bypass_actors });
export async function rulesetList(gh, { repo }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`repos/${place.full}/rulesets`, 100);
	return { repo: place.full, items: items.map(({ id, name, target, enforcement }) => ({ id, name, target, enforcement })), truncated };
}
export async function rulesetView(gh, { repo, number }) {
	const place = await gh.repo(repo);
	return rules(await gh.rest("GET", `repos/${place.full}/rulesets/${number}`));
}
export async function rulesetCreate(gh, { repo, definition }) {
	const place = await gh.repo(repo);
	if (typeof definition !== "object" || definition === null || !definition.name || !Array.isArray(definition.rules)) wrong("--definition needs a JSON object with name and rules", "the shape is that of GitHub's ruleset API; read one with `ruleset view`");
	return rules(await gh.rest("POST", `repos/${place.full}/rulesets`, { body: definition }));
}
export async function rulesetDelete(gh, { repo, number }) {
	const place = await gh.repo(repo);
	await gh.rest("DELETE", `repos/${place.full}/rulesets/${number}`);
	return { repo: place.full, id: number, deleted: true };
}

const searches = {
	repos: (entry) => ({ repo: entry.full_name, description: entry.description, stars: entry.stargazers_count, updated: entry.updated_at, url: entry.html_url }),
	issues: (entry) => ({ repo: entry.repository_url?.split("/repos/")[1] ?? null, number: entry.number, title: entry.title, state: entry.state, pull: entry.pull_request !== undefined, url: entry.html_url }),
	code: (entry) => ({ repo: entry.repository?.full_name ?? null, path: entry.path, url: entry.html_url }),
	commits: (entry) => ({ repo: entry.repository?.full_name ?? null, sha: entry.sha, subject: entry.commit?.message?.split("\n")[0], url: entry.html_url }),
};
export async function search(gh, { kind, query, limit = 30 }) {
	const rows = [];
	let total = 0;
	let incomplete = false;
	for (let page = 1; rows.length < limit && page <= 10; page++) {
		const answer = await gh.rest("GET", `search/${kind === "repos" ? "repositories" : kind}`, { query: { q: query, per_page: 100, page } });
		total = answer.total_count ?? 0;
		incomplete ||= answer.incomplete_results === true;
		rows.push(...(answer.items ?? []));
		if ((answer.items ?? []).length < 100) break;
	}
	return { query, total, items: rows.slice(0, limit).map(searches[kind]), truncated: incomplete || total > Math.min(rows.length, limit) };
}

const scope = (place, environment) => (environment ? `repos/${place.full}/environments/${encodeURIComponent(environment)}` : `repos/${place.full}/actions`);
export async function secretList(gh, { repo, environment }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`${scope(place, environment)}/secrets`, 1000, { key: "secrets" });
	return { repo: place.full, items: items.map(({ name, updated_at }) => ({ name, updated: updated_at })), truncated };
}
/** The value comes from a file or stdin only, is sealed with the repository's key here and never printed. */
export async function secretSet(gh, { repo, name, input, environment }, read = (path) => readFileSync(path === "-" ? 0 : path)) {
	const place = await gh.repo(repo);
	if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(name) || /^GITHUB_/i.test(name)) wrong("a secret name has letters, digits and _, does not start with a digit or GITHUB_");
	const value = read(input);
	if (value.length === 0) wrong("the input is empty");
	const key = await gh.rest("GET", `${scope(place, environment)}/secrets/public-key`);
	const sealed = seal(value, Buffer.from(String(key.key), "base64")).toString("base64");
	await gh.rest("PUT", `${scope(place, environment)}/secrets/${name}`, { body: { encrypted_value: sealed, key_id: key.key_id } });
	return { repo: place.full, name, ...(environment ? { environment } : {}), set: true, bytes: value.length };
}
export async function secretDelete(gh, { repo, name, environment }) {
	const place = await gh.repo(repo);
	await gh.rest("DELETE", `${scope(place, environment)}/secrets/${name}`);
	return { repo: place.full, name, deleted: true };
}

export async function variableList(gh, { repo, environment }) {
	const place = await gh.repo(repo);
	const { items, truncated } = await gh.list(`${scope(place, environment)}/variables`, 1000, { key: "variables" });
	return { repo: place.full, items: items.map(({ name, value, updated_at }) => ({ name, value, updated: updated_at })), truncated };
}
export async function variableSet(gh, { repo, name, value, environment }) {
	const place = await gh.repo(repo);
	const base = `${scope(place, environment)}/variables`;
	try {
		await gh.rest("PATCH", `${base}/${name}`, { body: { name, value } });
	} catch (error) {
		if (error.kind !== "not_found") throw error;
		await gh.rest("POST", base, { body: { name, value } });
	}
	return { repo: place.full, name, value };
}
export async function variableDelete(gh, { repo, name, environment }) {
	const place = await gh.repo(repo);
	await gh.rest("DELETE", `${scope(place, environment)}/variables/${name}`);
	return { repo: place.full, name, deleted: true };
}
