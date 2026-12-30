import { operations, validate } from "./surface.mjs";
import { createGitHub, GitHubError, redact } from "./wire.mjs";
export { surface } from "./surface.mjs";
export { GitHubError };

// No file indirection, implicit write authority or auth lookup at import time.
export function createClient({ readOnly = true, fetch, token, origin, sleep, now } = {}) {
	const client = {};
	for (const op of operations) {
		if (!op.readOnly && readOnly !== false) continue;
		const group = client[op.namespace] ??= {};
		group[op.method] = async (args = {}) => {
			validate(op.command, args);
			if (Object.hasOwn(args, "output")) throw new GitHubError("usage", "file output is CLI-only");
			const provider = token && {
				async get() {
					const value = await token();
					if (!value || typeof value !== "string") throw new GitHubError("auth", "no injected credential");
					return { token: value, from: "injected" };
				},
				forget() {},
			};
			const gh = createGitHub({ fetch, token: provider, origin, sleep, now });
			try {
				const result = await op.command.run(gh, args);
				return JSON.parse(gh.serialize(result));
			} catch (error) {
				if (!(error instanceof GitHubError)) throw new GitHubError("error", "GitHub operation failed");
				throw new GitHubError(error.kind, await gh.hide(redact(error.message)), await gh.hide(error.hint));
			}
		};
	}
	return client;
}
export const client = createClient();
