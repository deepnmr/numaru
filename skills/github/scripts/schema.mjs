import { GitHubError } from "./wire.mjs";

export const camel = (name) => name.replace(/-(\w)/g, (_, letter) => letter.toUpperCase());
const types = {
	text: { type: "string" }, number: { type: "integer", minimum: 0, maximum: 999999999999999 },
	flag: { type: "boolean" }, list: { type: "array", items: { type: "string" } }, json: {},
};
export function schema(command) {
	const options = { repo: "text", ...command.options };
	if (command.number) options.number = command.number === true ? "number!" : "number";
	if (command.word) options[command.word] = "text!";
	const properties = {};
	const required = [];
	for (const [key, spec] of Object.entries(options)) {
		const name = camel(key);
		if (spec.includes("!")) required.push(name);
		properties[name] = Array.isArray(spec) ? { type: "string", enum: spec.filter((v) => v !== "!") } : { ...types[spec.replace("!", "")] };
		if (["number", "limit"].includes(name)) properties[name].minimum = 1;
	}
	return { type: "object", properties, required, additionalProperties: false };
}
export function validate(command, args) {
	const { properties, required } = schema(command);
	const invalid = () => { throw new GitHubError("usage", "invalid arguments; see the command schema"); };
	if (!args || typeof args !== "object" || Array.isArray(args) || ![Object.prototype, null].includes(Object.getPrototypeOf(args))) invalid();
	for (const key of required) if (!Object.hasOwn(args, key) || args[key] === "" || args[key] === undefined) invalid();
	for (const [key, value] of Object.entries(args)) {
		if (!Object.hasOwn(properties, key)) invalid();
		const { type, minimum, maximum, enum: choices } = properties[key];
		if (choices && !choices.includes(value)) invalid();
		if (type === "array") {
			if (!Array.isArray(value) || value.some((entry) => typeof entry !== "string")) invalid();
		} else if (type === "integer") {
			if (!Number.isSafeInteger(value) || value < minimum || value > maximum) invalid();
		} else if (type && typeof value !== type) invalid();
	}
}
