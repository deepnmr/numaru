// What may stop a merge before it is sent: a freeze of the repository in the Actions variable MERGE_FREEZE, and a
// `merge-guard` status that a server set on the head. And the merge queue, for repositories that use one.
import { GitHubError } from "./wire.mjs";

const FREEZE = "MERGE_FREEZE";
const STATUS = "merge-guard";

/** A flag that cannot be read still freezes: a typo must not open the repository. */
export function freezeOf(raw, now) {
	if (raw === undefined || raw.trim() === "") return null;
	let value;
	try {
		value = JSON.parse(raw);
	} catch {
		return { allow: [], owner: null, reason: `${FREEZE} is no JSON, so everything is frozen`, until: null };
	}
	if (typeof value !== "object" || value === null || Array.isArray(value)) return { allow: [], owner: null, reason: `${FREEZE} is no JSON object, so everything is frozen`, until: null };
	const until = typeof value.expires === "string" ? value.expires : null;
	if (until !== null && Date.parse(until) <= now) return null;
	return { allow: Array.isArray(value.allow) ? value.allow.filter(Number.isInteger) : [], owner: typeof value.owner === "string" ? value.owner : null, reason: typeof value.reason === "string" ? value.reason : null, until };
}

export async function guardOf(gh, place, number, head) {
	let raw;
	try {
		raw = String((await gh.rest("GET", `repos/${place.full}/actions/variables/${FREEZE}`)).value ?? "");
	} catch (error) {
		if (error.kind !== "not_found") throw error;
	}
	const freeze = freezeOf(raw, gh.now());
	const refusals = [];
	if (freeze && !freeze.allow.includes(number))
		refusals.push(`${place.full} is frozen${freeze.owner ? ` by ${freeze.owner}` : ""}${freeze.reason ? ` (${freeze.reason})` : ""}; allowed: ${freeze.allow.map((entry) => `#${entry}`).join(", ") || "none"}${freeze.until ? `; until ${freeze.until}` : ""}`);
	const sha = head ?? (await gh.rest("GET", `repos/${place.full}/pulls/${number}`)).head.sha;
	const statuses = (await gh.rest("GET", `repos/${place.full}/commits/${sha}/status`)).statuses ?? [];
	const server = statuses.find((entry) => entry.context === STATUS);
	if (server && !["success", "pending"].includes(server.state)) refusals.push(`the ${STATUS} status says ${server.state}: ${server.description ?? "no reason given"}`);
	return { repo: place.full, number, ok: refusals.length === 0, refusals, freeze, fixForward: freeze !== null && freeze.allow.includes(number) };
}

export async function prGuard(gh, { repo, number }) {
	return guardOf(gh, await gh.repo(repo), number);
}

/** Refuses a guarded merge, or posts on the pull request who passed the guard and why. */
export async function passGuard(gh, place, number, head, override) {
	const verdict = await guardOf(gh, place, number, head);
	if (verdict.ok) return undefined;
	const reason = override?.trim();
	if (!reason) throw new GitHubError("forbidden", verdict.refusals.join("; "), "merge after the freeze ends, or, on the user's word, pass --override-guard with the reason");
	const login = (await gh.rest("GET", "user")).login;
	await gh.rest("POST", `repos/${place.full}/issues/${number}/comments`, { body: { body: `Merged past the merge guard by @${login}: ${reason}\n\n${verdict.refusals.map((entry) => `- ${entry}`).join("\n")}` } });
	return verdict.refusals;
}

const node = async (gh, place, number) => {
	const found = (await gh.graphql("query Id($owner: String!, $name: String!, $number: Int!) { repository(owner: $owner, name: $name) { pullRequest(number: $number) { id isInMergeQueue } } }", { owner: place.owner, name: place.name, number })).repository?.pullRequest;
	if (!found) throw new GitHubError("not_found", `${place.full} has no pull request ${number}`, "check the number");
	return found;
};

export async function prQueue(gh, { repo, number, matchHead, overrideGuard }) {
	if (!/^[0-9a-f]{40}$/.test(matchHead ?? "")) throw new GitHubError("usage", "--match-head takes the whole commit id of 40 hex digits", "read it with `pr view`");
	const place = await gh.repo(repo);
	const passed = await passGuard(gh, place, number, matchHead, overrideGuard);
	const pull = await node(gh, place, number);
	const entry = (await gh.graphql("mutation Queue($id: ID!, $head: GitObjectID!) { enqueuePullRequest(input: { pullRequestId: $id, expectedHeadOid: $head }) { mergeQueueEntry { position state } } }", { id: pull.id, head: matchHead })).enqueuePullRequest.mergeQueueEntry;
	return { repo: place.full, number, queued: true, position: entry?.position ?? null, state: entry?.state ?? null, ...(passed ? { guardPassed: passed } : {}) };
}

export async function prDequeue(gh, { repo, number }) {
	const place = await gh.repo(repo);
	const pull = await node(gh, place, number);
	if (!pull.isInMergeQueue) return { repo: place.full, number, queued: false, note: "it was not in the queue" };
	await gh.graphql("mutation Dequeue($id: ID!) { dequeuePullRequest(input: { id: $id }) { clientMutationId } }", { id: pull.id });
	return { repo: place.full, number, queued: false };
}
