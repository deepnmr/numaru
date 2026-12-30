import { GitHubError } from "./wire.mjs";

export async function connection(limit = 30, load) {
	const items = [];
	const seen = new Set();
	let cursor = null;
	for (;;) {
		const page = await load("(first:$size,after:$cursor)", ",$size:Int!,$cursor:String", { size: Math.min(100, limit - items.length), cursor });
		if (!Array.isArray(page?.nodes)) throw new GitHubError("invalid_response", "missing connection");
		items.push(...page.nodes.filter(Boolean));
		const info = page.pageInfo;
		if (!info?.hasNextPage || items.length >= limit) return { items: items.slice(0, limit), truncated: items.length > limit || !!info?.hasNextPage };
		cursor = info.endCursor;
		if (!cursor || seen.has(cursor)) throw new GitHubError("invalid_response", "invalid pagination cursor");
		seen.add(cursor);
	}
}

const summary = "id number title url closed shortDescription";
const fields = `... on ProjectV2FieldCommon { id name dataType }
	... on ProjectV2SingleSelectField { options { id name } }
	... on ProjectV2IterationField { configuration { iterations { id title startDate duration } } }`;
const items = `id type isArchived content {
	... on DraftIssue { id title }
	... on Issue { id number title url repository { nameWithOwner } }
	... on PullRequest { id number title url repository { nameWithOwner } }
} fieldValues(first:30) { nodes {
	... on ProjectV2ItemFieldSingleSelectValue { name optionId }
	... on ProjectV2ItemFieldTextValue { text }
	... on ProjectV2ItemFieldDateValue { date }
	... on ProjectV2ItemFieldNumberValue { number }
} pageInfo { hasNextPage } }`;
const usage = (message) => { throw new GitHubError("usage", message); };
async function ownerQuery(gh, { owner, number }, part, extra = "", variables = {}) {
	const login = owner === "@me" ? (await gh.rest("GET", "user")).login : owner;
	const selection = number ? `projectV2(number:$number){${part}}` : part;
	const data = await gh.graphql(`query($login:String!${number ? ",$number:Int!" : ""}${extra}) {
		repositoryOwner(login:$login){ id ... on ProjectV2Owner { ${selection} } }
	}`, { login, ...(number ? { number } : {}), ...variables });
	const result = number ? data.repositoryOwner?.projectV2 : data.repositoryOwner;
	if (!result?.id) throw new GitHubError("not_found", "project or owner unavailable");
	return result;
}
function list(key, selection) {
	return {
		about: `List ${key} for a user or organization`, readOnly: true, number: key !== "projectsV2", options: { owner: "text!", limit: "number" },
		run: (gh, args) => connection(args.limit, async (page, extra, vars) => {
			const part = `${key}${page}{nodes{${selection}} pageInfo{endCursor hasNextPage}}`;
			const result = await ownerQuery(gh, args, args.number ? `id ${part}` : part, extra, vars);
			return result[key];
		}),
	};
}
// All mutation names and selections are constants. Never splice input into a document.
async function mutate(gh, action, input, selection) {
	const type = action[0].toUpperCase() + action.slice(1) + "Input!";
	const result = await gh.graphql(`mutation($input:${type}){${action}(input:$input){${selection}}}`, { input });
	if (!result[action]) throw new GitHubError("invalid_response", "missing project result");
	return result[action];
}
function change(about, options, apply, number = true) {
	return {
		about, number, options: { owner: "text!", ...options },
		async run(gh, args) {
			const target = await ownerQuery(gh, args, number ? "id title" : "__typename");
			return apply(gh, target, args);
		},
	};
}
const title = { title: "text!" };
const item = { id: "text!" };
const update = (gh, id, patch) => mutate(gh, "updateProjectV2", { projectId: id, ...patch }, `projectV2{${summary}}`);
function link(action) {
	return change(`${action} a repository`, { repo: "text!" }, async (gh, project, args) => {
		const { owner, name } = await gh.repo(args.repo);
		const result = await gh.graphql("query($owner:String!,$name:String!){repository(owner:$owner,name:$name){id}}", { owner, name });
		if (!result.repository?.id) throw new GitHubError("not_found", "repository unavailable");
		return mutate(gh, action === "link" ? "linkProjectV2ToRepository" : "unlinkProjectV2FromRepository", { projectId: project.id, repositoryId: result.repository.id }, "repository{id}");
	});
}
export const projects = {
	list: list("projectsV2", summary),
	view: { about: "Project details and totals", number: true, readOnly: true, options: { owner: "text!" }, run: (gh, args) => ownerQuery(gh, args, `${summary} readme items{totalCount} fields{totalCount}`) },
	"field-list": list("fields", fields), "item-list": list("items", items),
	create: change("Create a project", title, (gh, owner, args) => mutate(gh, "createProjectV2", { ownerId: owner.id, title: args.title }, `projectV2{${summary}}`), false),
	copy: change("Copy within the same owner", { ...title, drafts: "flag" }, async (gh, project, args) => {
		const owner = await ownerQuery(gh, { owner: args.owner }, "__typename");
		return mutate(gh, "copyProjectV2", { projectId: project.id, ownerId: owner.id, title: args.title, includeDraftIssues: !!args.drafts }, `projectV2{${summary}}`);
	}),
	edit: change("Edit text only", { title: "text", description: "text", readme: "text" }, (gh, project, { title, description, readme }) => {
		if ([title, description, readme].every((v) => v === undefined)) usage("supply project text");
		return update(gh, project.id, { title, shortDescription: description, readme });
	}),
	close: change("Close; --undo reopens", { undo: "flag" }, (gh, project, args) => update(gh, project.id, { closed: !args.undo })),
	delete: change("Delete only with the exact project title", { confirm: "text!" }, (gh, project, args) => {
		if (args.confirm !== project.title) usage("confirmation must match the title");
		return mutate(gh, "deleteProjectV2", { projectId: project.id }, "projectV2{id}");
	}),
	link: link("link"), unlink: link("unlink"),
	"mark-template": change("Mark as template; --undo removes mark", { undo: "flag" }, (gh, project, args) => mutate(gh, args.undo ? "unmarkProjectV2AsTemplate" : "markProjectV2AsTemplate", { projectId: project.id }, "projectV2{id template}")),
	"field-create": change("Add a project field", { name: "text!", "data-type": ["!", "TEXT", "NUMBER", "DATE", "SINGLE_SELECT"], "single-select-options": "list" }, (gh, project, args) => {
		const options = args.singleSelectOptions?.map((name) => ({ name, color: "GRAY", description: "" }));
		if ((args.dataType === "SINGLE_SELECT") !== !!options?.length) usage("select fields require options; other types do not take options");
		return mutate(gh, "createProjectV2Field", { projectId: project.id, name: args.name, dataType: args.dataType, singleSelectOptions: options }, `projectV2Field{${fields}}`);
	}),
	"field-delete": { about: "Remove field by node id", options: item, run: (gh, args) => mutate(gh, "deleteProjectV2Field", { fieldId: args.id }, "projectV2Field{... on ProjectV2FieldCommon{id}}") },
	"item-add": change("Add an issue or pull request by GitHub URL", { url: "text!" }, async (gh, project, args) => {
		if (!/^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/(issues|pull)\/\d+$/.test(args.url)) usage("expected issue or pull request URL");
		const { resource } = await gh.graphql("query($url:URI!){resource(url:$url){... on Issue{id} ... on PullRequest{id}}}", { url: args.url });
		if (!resource?.id) throw new GitHubError("not_found", "issue or pull request unavailable");
		return mutate(gh, "addProjectV2ItemById", { projectId: project.id, contentId: resource.id }, "item{id}");
	}),
	"item-create": change("Create a draft", { ...title, body: "text" }, (gh, project, args) => mutate(gh, "addProjectV2DraftIssue", { projectId: project.id, title: args.title, body: args.body }, "projectItem{id}")),
	"item-edit": change("Set or clear one field by id", { ...item, "field-id": "text!", text: "text", "number-value": "number", date: "text", "single-select-option-id": "text", "iteration-id": "text", clear: "flag" }, (gh, project, args) => {
		const { text, numberValue: number, date, singleSelectOptionId, iterationId } = args;
		const value = { text, number, date, singleSelectOptionId, iterationId };
		if (Object.values(value).filter((v) => v !== undefined).length + Number(!!args.clear) !== 1) usage("choose exactly one field value or clear");
		const input = { projectId: project.id, itemId: args.id, fieldId: args.fieldId };
		return args.clear ? mutate(gh, "clearProjectV2ItemFieldValue", input, "projectV2Item{id}") : mutate(gh, "updateProjectV2ItemFieldValue", { ...input, value }, "projectV2Item{id}");
	}),
	"item-archive": change("Archive; --undo restores", { ...item, undo: "flag" }, (gh, project, args) => mutate(gh, args.undo ? "unarchiveProjectV2Item" : "archiveProjectV2Item", { projectId: project.id, itemId: args.id }, "item{id isArchived}")),
	"item-delete": change("Remove an item from the project", item, (gh, project, args) => mutate(gh, "deleteProjectV2Item", { projectId: project.id, itemId: args.id }, "deletedItemId")),
};
