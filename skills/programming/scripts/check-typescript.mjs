#!/usr/bin/env node
// Strict-rule checker for TypeScript sources, part of the `programming` skill.
//   node check-typescript.mjs <file-or-dir>...
//
// Rule id                  Reported for                              Waiver on the same line
// no-any-assertion         `x as any`                                -
// no-unknown-assertion     `x as unknown`                            -
// no-ts-ignore             a `// @ts-ignore` comment                 -
// no-ts-expect-error       a `// @ts-expect-error` comment           -
// no-enum                  an `enum` declaration                     -
// no-non-null-assertion    the postfix `x!`                          -
// no-throw-literal         throwing a string, number or template     -
// no-mutable-export        `export let` / `export var`               -
// no-any-annotation        `: any` on a parameter, variable or property   // no-excuse-ok: any
// no-explicit-any-return   `(): any` on a function, method or arrow       // no-excuse-ok: any
// empty-catch              a catch block with no statements          // no-excuse-ok: catch (catch line)
// catch-without-narrowing  a catch that binds the error but neither uses `instanceof`
//                          nor re-throws (`throw <name>` / `throw new`)    // no-excuse-ok: catch (catch line)
// oversized-file           more than 250 lines of code               // allow: SIZE_OK — <reason> (first 10 lines)
//
// Files: .ts .tsx .mts .cts, declaration files (.d.ts .d.mts .d.cts) left out; folders are walked
// without .git .next .nuxt .turbo .yarn coverage dist build node_modules.
//
// The parser is the `typescript` package of the project being checked, resolved from the current
// working folder and never from this script's folder, so the script works from any skill install.
// TypeScript 7 is used through its API (`typescript/unstable/async` + `/unstable/ast`, or the stable
// `typescript/async` + `/ast` subpaths of later 7.x); TypeScript 5 and 6 through `ts.createSourceFile`.
//
// Exit status: 0 clean, 1 findings, 2 for usage problems (no arguments, a missing path, no TypeScript
// file found, or no `typescript` package in the caller project).
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { extname, join, resolve } from "node:path";
import { sizeProblem } from "./file-size.mjs";

const EXTENSIONS = new Set([".ts", ".tsx", ".mts", ".cts"]);
const SKIPPED = new Set([".git", ".next", ".nuxt", ".turbo", ".yarn", "build", "coverage", "dist", "node_modules"]);
const ANY_OK = /\/\/\s*no-excuse-ok:\s*any/;
const CATCH_OK = /\/\/\s*no-excuse-ok:\s*catch/;
const SUPPRESS = /\/\/\s*@ts-(ignore|expect-error)/g;

const fail = (message) => {
	console.error(message);
	process.exit(2);
};

/** Loads a TypeScript front end from the caller's project: `{ ts, parse(files) => Map<file, SourceFile> }`. */
function loadCompiler() {
	const fromCaller = createRequire(join(process.cwd(), "x.cjs"));
	const attempt = (load) => {
		try {
			return load();
		} catch {
			return undefined;
		}
	};
	for (const prefix of ["typescript/unstable/", "typescript/"]) {
		const api = attempt(() => fromCaller(`${prefix}async`));
		const ast = attempt(() => fromCaller(`${prefix}ast`));
		if (typeof api?.API === "function" && typeof ast?.isAsExpression === "function") return { ts: ast, parse: (files) => parseWithApi(api, files) };
	}
	const classic = attempt(() => fromCaller("typescript"));
	if (typeof classic?.createSourceFile === "function") return { ts: classic, parse: async (files) => parseClassic(classic, files) };
	return fail(`error: the "typescript" package cannot be loaded from the caller project (${process.cwd()}). Add it to that project (for example \`bun add -d typescript\`) and run again.`);
}

async function parseWithApi(api, files) {
	const compiler = new api.API({ cwd: process.cwd() });
	try {
		// 7.0 opens files through updateSnapshot(params); later 7.x through createSnapshot(params).
		const snapshot = typeof compiler.createSnapshot === "function" ? await compiler.createSnapshot({ openFiles: [...files] }) : await compiler.updateSnapshot({ openFiles: [...files] });
		try {
			const pairs = await Promise.all(
				files.map(async (file) => {
					const project = await snapshot.getDefaultProjectForFile(file);
					const tree = await project?.program.getSourceFile(file);
					if (tree === undefined) throw new Error(`TypeScript returned no syntax tree for ${file}`);
					return [file, tree];
				}),
			);
			return new Map(pairs);
		} finally {
			await snapshot.dispose();
		}
	} finally {
		await compiler.close();
	}
}

function parseClassic(ts, files) {
	const kindOf = (file) => (extname(file).toLowerCase() === ".tsx" ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
	return new Map(files.map((file) => [file, ts.createSourceFile(file, readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true, kindOf(file))]));
}

const wanted = (name) => EXTENSIONS.has(extname(name).toLowerCase()) && !/\.d\.(ts|mts|cts)$/.test(name);

function collect(inputs) {
	const found = [];
	const walk = (folder) => {
		for (const entry of readdirSync(folder, { withFileTypes: true })) {
			const full = join(folder, entry.name);
			if (entry.isDirectory()) {
				if (!SKIPPED.has(entry.name)) walk(full);
			} else if (wanted(entry.name)) found.push(full);
		}
	};
	for (const input of inputs) {
		const target = resolve(input);
		if (!existsSync(target)) fail(`Path does not exist: ${target}`);
		if (statSync(target).isFile()) {
			if (wanted(target)) found.push(target);
		} else walk(target);
	}
	return found;
}

function inspect(ts, file, tree) {
	const out = [];
	const lineStarts = tree.getLineStarts();
	const lineText = (line) => tree.text.slice(lineStarts[line], line + 1 < lineStarts.length ? lineStarts[line + 1] : tree.getEnd());
	const where = (node) => tree.getLineAndCharacterOfPosition(node.getStart(tree));
	const add = (ruleId, node, message) => {
		const { line, character } = where(node);
		out.push({ ruleId, file, line: line + 1, column: character + 1, message });
	};
	const textOf = (node) => node.getText(tree);
	// TypeScript 7 names two of the guards isParameterDeclaration and isPropertySignatureDeclaration.
	const valueTypes = [ts.isParameter ?? ts.isParameterDeclaration, ts.isVariableDeclaration, ts.isPropertyDeclaration, ts.isPropertySignature ?? ts.isPropertySignatureDeclaration];
	const functionTypes = [ts.isFunctionDeclaration, ts.isMethodDeclaration, ts.isArrowFunction, ts.isFunctionExpression];

	const visit = (node) => {
		if (ts.isAsExpression(node)) {
			const target = textOf(node.type);
			if (target === "any") add("no-any-assertion", node, "`as any`; narrow with a type guard or fix the types");
			if (target === "unknown") add("no-unknown-assertion", node, "`as unknown`; fix the types instead");
		}
		if (ts.isEnumDeclaration(node)) add("no-enum", node, "`enum`; use an `as const` object with a literal union type");
		if (ts.isNonNullExpression(node)) add("no-non-null-assertion", node, "`x!`; narrow the value or use optional chaining");
		if (ts.isThrowStatement(node) && node.expression) {
			const thrown = node.expression;
			if (ts.isStringLiteral(thrown) || ts.isNumericLiteral(thrown) || ts.isNoSubstitutionTemplateLiteral(thrown)) add("no-throw-literal", node, "a literal is thrown; throw an Error subclass");
			if (ts.isTemplateExpression(thrown)) add("no-throw-literal", node, "a template string is thrown; throw an Error subclass");
		}
		if (ts.isVariableStatement(node) && node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
			if ((node.declarationList.flags & ts.NodeFlags.Const) === 0) add("no-mutable-export", node, "`export let/var`; export a `const`");
		}
		if (node.kind === ts.SyntaxKind.AnyKeyword && !ANY_OK.test(lineText(where(node).line))) {
			const owner = node.parent;
			if (owner && !ts.isAsExpression(owner)) {
				if (valueTypes.some((is) => is(owner))) add("no-any-annotation", node, "`: any` annotation; type it `unknown` and narrow");
				else if (functionTypes.some((is) => is(owner))) add("no-explicit-any-return", node, "`(): any` return type; name the real type");
			}
		}
		if (ts.isCatchClause(node) && !CATCH_OK.test(lineText(where(node).line))) {
			const body = node.block;
			if (body.statements.length === 0) {
				add("empty-catch", node, "empty `catch`; handle the error, re-throw it, or drop the try/catch");
			} else if (node.variableDeclaration) {
				const name = textOf(node.variableDeclaration.name);
				const text = textOf(body);
				const handled = text.includes("instanceof") || text.includes(`throw ${name}`) || text.includes("throw new");
				if (!handled) add("catch-without-narrowing", node, "`catch` neither narrows with `instanceof` nor re-throws; do one of them");
			}
		}
		node.forEachChild(visit);
	};
	visit(tree);

	const source = readFileSync(file, "utf8");
	const size = sizeProblem(source, { regex: true });
	if (size !== undefined) out.push({ ruleId: "oversized-file", file, line: 1, column: 1, message: size });
	for (const hit of source.matchAll(SUPPRESS)) {
		const { line, character } = tree.getLineAndCharacterOfPosition(hit.index);
		const kind = hit[1];
		out.push({ ruleId: kind === "ignore" ? "no-ts-ignore" : "no-ts-expect-error", file, line: line + 1, column: character + 1, message: `\`@ts-${kind}\`; fix the type underneath` });
	}
	return out;
}

const args = process.argv.slice(2);
if (args.length === 0) fail("usage: check-typescript.mjs <file-or-dir>...");
const files = collect(args);
if (files.length === 0) fail("No TypeScript files found.");
const { ts, parse } = loadCompiler();
const trees = await parse(files);
const findings = files.flatMap((file) => inspect(ts, file, trees.get(file)));
if (findings.length === 0) {
	console.log(`No violations in ${files.length} file(s).`);
	process.exit(0);
}
for (const v of findings) console.error(`${v.file}:${v.line}:${v.column}: [${v.ruleId}] ${v.message}`);
console.error(`\n${findings.length} violation(s) in ${files.length} file(s).`);
process.exit(1);
