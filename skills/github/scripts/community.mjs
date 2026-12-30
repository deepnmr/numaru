import { GitHubError, parseRepo } from "./wire.mjs";

const write = (about, options, run) => ({ about, options, run, readOnly: false });
const numbered = (...definition) => ({ ...write(...definition), number: true });
const present = (value) => typeof value === "string" && value.trim() !== "";
function requireInput(condition, message) {
	if (!condition) throw new GitHubError("usage", message);
}
function confirmTarget({ number, confirm }, full) {
	requireInput(confirm === `${full}#${number}`, "repeat owner/name#number with --confirm");
}
function changes(fields) {
	requireInput(Object.values(fields).some((value) => value !== undefined), "supply a change");
	return fields;
}

// The operation selects the document; user input only enters through variables.
function discussionWrite(field, options, fields) {
	const create = field === "createDiscussion";
	const answer = field === "markDiscussionCommentAsAnswer";
	const target = create ? "discussionCategory(slug:$category)" : "discussion(number:$number)";
	const query = `query($owner:String!, $name:String!, ${create ? "$category:String!" : "$number:Int!"}${answer ? ", $comment:ID!" : ""}) {
		repository(owner:$owner, name:$name) { id ${target} { id } }
		${answer ? "node(id:$comment) { ... on DiscussionComment { id discussion { id } } }" : ""}
	}`;
	const type = field[0].toUpperCase() + field.slice(1) + "Input";
	const result = field === "deleteDiscussion" ? "__typename" : field === "addDiscussionComment" || answer ? "comment { id url }" : "discussion { number url }";
	const mutation = `mutation($input:${type}!) { ${field}(input:$input) { ${result} } }`;
	return async (gh, args) => {
		const { owner, name, full } = await gh.repo(args.repo);
		if (options.confirm) confirmTarget(args, full);
		for (const key of ["title", "body", "category", "commentId"]) {
			if (args[key] !== undefined) requireInput(present(args[key]), `empty ${key}`);
		}
		const input = fields(args);
		const { repository, node } = await gh.graphql(query, { owner, name, number: args.number, category: args.category, comment: args.commentId });
		const id = create ? repository?.discussionCategory?.id : repository?.discussion?.id;
		if (!present(id) || !present(repository?.id)) throw new GitHubError("not_found", "discussion or category unavailable");
		if (answer) {
			if (node?.discussion?.id !== id || node.id !== args.commentId) throw new GitHubError("not_found", "comment unavailable on this discussion");
			input.id = node.id;
		} else if (create) {
			input.repositoryId = repository.id;
			input.categoryId = id;
		} else input.discussionId = id;
		const data = await gh.graphql(mutation, { input });
		const payload = data[field];
		if (!payload) throw new GitHubError("invalid_response", "missing discussion mutation payload");
		return { repo: full, number: payload.discussion?.number ?? args.number, url: payload.comment?.url ?? payload.discussion?.url, commentId: payload.comment?.id };
	};
}

function topic(about, options, operation) {
	const command = operation.field === "createDiscussion" ? write : numbered;
	return command(about, options, discussionWrite(operation.field, options, operation.fields));
}
const discussion = {
	create: topic("Open a discussion in a category by slug", { category: "text!", title: "text!", body: "text!" }, {
		field: "createDiscussion", fields: ({ title, body }) => ({ title, body }),
	}),
	edit: topic("Change discussion title or body", { title: "text", body: "text" }, {
		field: "updateDiscussion", fields: ({ title, body }) => changes({ title, body }),
	}),
	comment: topic("Post a discussion comment", { body: "text!" }, {
		field: "addDiscussionComment", fields: ({ body }) => ({ body }),
	}),
	close: topic("Close a discussion; --confirm owner/name#number", { reason: ["resolved", "outdated", "duplicate"], confirm: "text!" }, {
		field: "closeDiscussion", fields: ({ reason = "resolved" }) => ({ reason: reason.toUpperCase() }),
	}),
	"mark-answer": topic("Accept a comment by GraphQL node ID", { "comment-id": "text!" }, {
		field: "markDiscussionCommentAsAnswer", fields: () => ({}),
	}),
	delete: topic("Delete a discussion; --confirm owner/name#number", { confirm: "text!" }, {
		field: "deleteDiscussion", fields: () => ({}),
	}),
};

const milestoneOptions = { title: "text", description: "text", state: ["open", "closed"], "due-on": "text" };
function milestoneWrite(method) {
	return async (gh, args) => {
		const { title, description, state, dueOn, number } = args;
		const { full } = await gh.repo(args.repo);
		if (method === "DELETE" || (method === "PATCH" && state === "closed")) confirmTarget(args, full);
		if (title !== undefined) requireInput(present(title), "empty milestone title");
		if (dueOn !== undefined) {
			const date = new Date(dueOn);
			requireInput(Number.isFinite(date.getTime()) && date.toISOString().replace(".000Z", "Z") === dueOn, "use YYYY-MM-DDTHH:MM:SSZ for --due-on");
		}
		const body = method === "DELETE" ? undefined : changes({ title, description, state, due_on: dueOn });
		const path = `repos/${full}/milestones${number === undefined ? "" : `/${number}`}`;
		const result = await gh.rest(method, path, { body });
		return { repo: full, number: result.number ?? number, url: result.html_url, state: result.state };
	};
}
const milestone = {
	create: write("Create a milestone; due date in UTC", { ...milestoneOptions, title: "text!" }, milestoneWrite("POST")),
	edit: numbered("Update a milestone; closing requires --confirm owner/name#number", { ...milestoneOptions, confirm: "text" }, milestoneWrite("PATCH")),
	delete: numbered("Delete a milestone; --confirm owner/name#number", { confirm: "text!" }, milestoneWrite("DELETE")),
};

const hex = /^[0-9a-f]{6}$/i;
const label = {
	edit: write("Rename or update a label by name", { name: "text!", "new-name": "text", color: "text", description: "text" }, async (gh, args) => {
		const { name, newName, color, description } = args;
		requireInput(present(name) && (newName === undefined || present(newName)), "supply nonempty label names");
		requireInput(color === undefined || hex.test(color), "color needs six hex digits");
		const body = changes({ new_name: newName, color, description });
		const { full } = await gh.repo(args.repo);
		const result = await gh.rest("PATCH", `repos/${full}/labels/${encodeURIComponent(name)}`, { body });
		return { repo: full, name: result.name, color: result.color };
	}),
	clone: write("Add missing labels from --from owner/name; --confirm destination owner/name", { from: "text!", confirm: "text!" }, async (gh, args) => {
		const { full } = await gh.repo(args.repo);
		const source = parseRepo(args.from);
		requireInput(source?.full === args.from && source.full.toLowerCase() !== full.toLowerCase(), "give a different source owner/name");
		requireInput(args.confirm === full, "confirm the destination owner/name");
		const path = `repos/${full}/labels`;
		const incoming = await gh.list(`repos/${source.full}/labels`, 1000);
		const existing = await gh.list(path, 1000);
		if (incoming.truncated || existing.truncated) throw new GitHubError("usage", "clone supports up to 1000 labels per repository");
		const names = new Set(existing.items.map((item) => item.name.toLowerCase()));
		const pending = incoming.items.filter(({ name }) => !names.has(name.toLowerCase()));
		for (const { name, color, description } of pending) {
			await gh.rest("POST", path, { body: { name, color, description } });
		}
		return { repo: full, from: source.full, created: pending.length, skipped: incoming.items.length - pending.length };
	}),
};

function thread(method) {
	return async (gh, { number, confirm }) => {
		if (method === "DELETE") requireInput(confirm === number, "confirm the notification thread ID");
		const path = `notifications/threads/${number}`;
		if (method === "PUT") await gh.rest(method, `${path}/subscription`, { body: { ignored: false } });
		else await gh.rest(method, path);
		return { threadId: number };
	};
}
const notification = {
	read: numbered("Mark one notification thread as read", {}, thread("PATCH")),
	done: numbered("Mark one notification done; repeat the thread ID with --confirm", { confirm: "number!" }, thread("DELETE")),
	subscribe: numbered("Subscribe to one notification thread", {}, thread("PUT")),
};

export const community = { discussion, milestone, label, notification };
