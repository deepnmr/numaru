// What numaru itself would do: its default servers, the user's settings over them, and how it finds a program.
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { schemaProblems } from "../../../src/admin/doctor.ts";
import { codetools } from "../../../src/codetools/index.ts";
import { executable } from "../../../src/core/executable.ts";

export const defaults = codetools.settings.defaults.servers;

export function settingsPath(given) {
	if (given) return given;
	const agent = process.env.PI_CODING_AGENT_DIR || join(process.env.NUMARU_HOME || join(homedir(), ".numaru"), "agent");
	return join(agent, "layer-data", "numaru", "settings.json");
}

/** The servers entry of the settings file, and what numaru's own settings check says about the codetools section. */
export function storedServers(path) {
	if (!existsSync(path)) return { servers: {}, problems: [] };
	let value;
	try {
		value = JSON.parse(readFileSync(path, "utf8"));
	} catch (error) {
		return { servers: {}, problems: [`${path} is not JSON: ${error.message}`] };
	}
	const section = value?.codetools ?? {};
	const problems = schemaProblems(section, codetools.settings.schema, "codetools");
	return { servers: problems.length === 0 ? (section.servers ?? {}) : {}, problems };
}

/** numaru's order: its own keys first, a key of the user in place of the default of the same name, new keys after them. */
export const merged = (stored) => ({ ...defaults, ...stored });
export const route = (servers, extension) => Object.entries(servers).find(([, server]) => server.extensions.includes(extension))?.[0];

/** Where numaru finds the program: PATH always, the project's node_modules/.bin only once the folder is trusted. */
export function locate(command, root) {
	const anywhere = executable(command, root, false);
	if (anywhere) return { path: anywhere, onlyWhenTrusted: false };
	const trusted = executable(command, root, true);
	return trusted ? { path: trusted, onlyWhenTrusted: true } : undefined;
}
