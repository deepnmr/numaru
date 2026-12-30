import { GitHubError, parseRepo } from "./wire.mjs";

const write = (about, options, run) => ({ about, number: true, readOnly: false, options, run });
const usage = (message) => { throw new GitHubError("usage", message); };
const sha = /^[a-f0-9]{40}$/i;
const positive = (n) => Number.isSafeInteger(n) && n > 0;
const text = (value) => typeof value === "string" && value.trim().length > 0;

async function send(gh, { repo, number }, { method = "POST", path, body }) {
	const { full } = await gh.repo(repo);
	const result = await gh.rest(method, `repos/${full}/${path}`, { body });
	return { repo: full, number, id: result.id, state: result.state, url: result.html_url };
}

const conversation = {
	lock: write("Lock the conversation", { reason: ["off-topic", "too heated", "resolved", "spam"] }, (gh, args) =>
		send(gh, args, { method: "PUT", path: `issues/${args.number}/lock`, body: { lock_reason: args.reason } })),
	unlock: write("Unlock the conversation", {}, (gh, args) =>
		send(gh, args, { method: "DELETE", path: `issues/${args.number}/lock` })),
};

function lineFields({ path, line, body, side = "RIGHT", startLine }) {
	if (!text(body) || !text(path) || path.includes("\0") || !positive(line) || !["LEFT", "RIGHT"].includes(side)) usage("expected path, positive line, body and optional LEFT or RIGHT side");
	if (startLine === undefined) return { path, line, body, side };
	if (!positive(startLine) || startLine >= line) usage("startLine must be positive and before line");
	return { path, line, body, side, start_line: startLine, start_side: side };
}

const reviews = {
	"line-comment": write("Post a diff comment at a full commit SHA", { commit: "text!", path: "text!", line: "number!", side: ["LEFT", "RIGHT"], "start-line": "number", body: "text!" }, async (gh, args) => {
		if (!sha.test(args.commit)) usage("--commit needs a full commit SHA");
		return send(gh, args, { path: `pulls/${args.number}/comments`, body: { commit_id: args.commit, ...lineFields(args) } });
	}),
	"edit-comment": write("Replace a diff comment; number is the comment ID", { body: "text!" }, async (gh, args) => {
		if (!text(args.body)) usage("empty comment");
		return send(gh, args, { method: "PATCH", path: `pulls/comments/${args.number}`, body: { body: args.body } });
	}),
	"delete-comment": write("Delete a diff comment by comment ID; repeat the ID with --confirm", { confirm: "number!" }, async (gh, args) => {
		if (args.confirm !== args.number) usage("confirm the comment ID");
		return send(gh, args, { method: "DELETE", path: `pulls/comments/${args.number}` });
	}),
	"dismiss-review": write("Dismiss a review with a reason", { "review-id": "number!", message: "text!" }, async (gh, args) => {
		if (!positive(args.reviewId) || !text(args.message)) usage("give a positive review ID and a message");
		return send(gh, args, { method: "PUT", path: `pulls/${args.number}/reviews/${args.reviewId}/dismissals`, body: { message: args.message } });
	}),
	"pending-review": write("Start an unpublished review; --comments is a JSON list of {path,line,body,startLine?,side?}", { commit: "text", body: "text", comments: "json" }, async (gh, args) => {
		const { commit, comments, body } = args;
		if (commit !== undefined && !sha.test(commit)) usage("--commit needs a full commit SHA");
		if (comments !== undefined && (!Array.isArray(comments) || comments.some((item) => !item || typeof item !== "object" || Object.keys(item).some((key) => !["path", "line", "body", "startLine", "side"].includes(key))))) usage("invalid review comments");
		// Omitting event is what keeps the review pending.
		return send(gh, args, { path: `pulls/${args.number}/reviews`, body: { commit_id: commit, body, comments: comments?.map(lineFields) } });
	}),
	"submit-review": write("Publish a pending review", { "review-id": "number!", event: ["!", "approve", "request_changes", "comment"], body: "text" }, async (gh, args) => {
		if (!positive(args.reviewId)) usage("give a positive review ID");
		if (args.event !== "approve" && !text(args.body)) usage("this event requires --body");
		return send(gh, args, { path: `pulls/${args.number}/reviews/${args.reviewId}/events`, body: { event: args.event.toUpperCase(), body: args.body } });
	}),
};

// Only module constants select GraphQL fields. Resolve IDs by repository and number, never from free-form mutation input.
async function change(gh, { repo, number }, { field, destination, input = {}, selection = "issue { number url }" }) {
	const { owner, name, full } = await gh.repo(repo);
	const subject = field === "revertPullRequest" ? "pullRequest" : "issue";
	const lookup = await gh.graphql(`query($owner:String!, $name:String!, $number:Int!${destination ? ", $toOwner:String!, $toName:String!" : ""}) {
		repository(owner:$owner, name:$name) { id ${subject}(number:$number) { id } }
		${destination ? "destination: repository(owner:$toOwner, name:$toName) { id }" : ""}
	}`, { owner, name, number, toOwner: destination?.owner, toName: destination?.name });
	const id = lookup.repository?.[subject]?.id;
	if (!text(id)) throw new GitHubError("not_found", "target unavailable");
	const repositoryId = destination ? lookup.destination?.id : lookup.repository.id;
	if ((destination || field === "createLinkedBranch") && !text(repositoryId)) throw new GitHubError("not_found", "repository unavailable");
	const type = field[0].toUpperCase() + field.slice(1) + "Input";
	const data = await gh.graphql(`mutation($input:${type}!) { ${field}(input:$input) { ${selection} } }`, {
		input: { [`${subject}Id`]: id, ...input, ...(destination || field === "createLinkedBranch" ? { repositoryId } : {}) },
	});
	if (!data[field]) throw new GitHubError("invalid_response", "missing mutation result");
	return { repo: full, number, ...data[field] };
}

const issue = {
	...conversation,
	pin: write("Pin an issue", {}, (gh, args) => change(gh, args, { field: "pinIssue" })),
	unpin: write("Unpin an issue", {}, (gh, args) => change(gh, args, { field: "unpinIssue" })),
	delete: write("Delete permanently; --confirm owner/name#number", { confirm: "text!" }, async (gh, args) => {
		const { full } = await gh.repo(args.repo);
		if (args.confirm !== `${full}#${args.number}`) usage("confirm owner/name#number");
		return change(gh, { repo: full, number: args.number }, { field: "deleteIssue", selection: "repository { nameWithOwner }" });
	}),
	transfer: write("Move this issue to --to owner/name", { to: "text!" }, async (gh, args) => {
		const destination = parseRepo(args.to);
		if (destination?.full !== args.to) usage("give the destination as owner/name");
		return change(gh, args, { field: "transferIssue", destination });
	}),
	develop: write("Create a linked branch in this repository from a full commit --oid", { branch: "text!", oid: "text!" }, async (gh, args) => {
		const { branch, oid } = args;
		if (!sha.test(oid) || !/^[a-zA-Z0-9_][\w./-]*$/.test(branch) || branch.includes("..") || branch.split("/").some((s) => !s || s.startsWith(".") || s.endsWith(".") || s.endsWith(".lock"))) usage("give a branch name and full commit SHA");
		return change(gh, args, { field: "createLinkedBranch", input: { name: branch, oid }, selection: "linkedBranch { ref { name } }" });
	}),
	react: write("React to the issue", { content: ["!", "+1", "-1", "laugh", "confused", "heart", "hooray", "rocket", "eyes"] }, (gh, args) =>
		send(gh, args, { path: `issues/${args.number}/reactions`, body: { content: args.content } })),
	"add-sub-issue": write("Attach a child by database ID, not issue number", { "sub-issue-id": "number!" }, async (gh, args) => {
		if (!positive(args.subIssueId)) usage("give a positive sub-issue ID");
		return send(gh, args, { path: `issues/${args.number}/sub_issues`, body: { sub_issue_id: args.subIssueId } });
	}),
};

export const reviewMore = {
	issue,
	pr: {
		...conversation,
		...reviews,
		revert: write("Open a revert pull request without merging it", { title: "text!", body: "text", draft: "flag" }, async (gh, args) => {
			if (!text(args.title)) usage("give a title for the revert");
			return change(gh, args, { field: "revertPullRequest", input: { title: args.title, body: args.body, draft: args.draft }, selection: "revertPullRequest { number url }" });
		}),
		checkout: { about: "Read-only checkout plan: fetch this ref into an isolated worktree and verify headSha", number: true, readOnly: true, async run(gh, { repo, number }) {
			const { full } = await gh.repo(repo);
			const pull = await gh.rest("GET", `repos/${full}/pulls/${number}`);
			const headSha = pull.head?.sha;
			if (!sha.test(headSha)) throw new GitHubError("invalid_response", "missing pull request head SHA");
			return { repo: full, number, ref: `refs/pull/${number}/head`, headSha };
		} },
	},
};
