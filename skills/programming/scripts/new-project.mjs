#!/usr/bin/env node
// Creates a new project with the strict setup of the `programming` skill.
//   node new-project.mjs python <name> [--path <parent>] [--lib]
//   node new-project.mjs rust <name> [--path <parent>]
//   node new-project.mjs go <name> [--path <parent>] [--module <module path>] [--purpose <text>]
//   node new-project.mjs typescript <name> [--path <parent>] [--lint oxc|biome]
// The project folder is <parent>/<name>; <parent> defaults to the current folder. An existing folder is
// never touched (exit 1). python needs `uv`, rust needs `cargo` (edition 2024, so Rust >= 1.85), go uses
// `go mod init` when `go` works and writes a plain go.mod otherwise. typescript lints with oxlint, oxfmt and tsgolint, or
// with Biome inside a folder that already uses Biome. Bad usage exits 2.
import { spawnSync } from "node:child_process";
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const usage = "usage: new-project.mjs <python|rust|typescript|go> <name> [--path <parent>] [--lib] [--module <path>] [--purpose <text>] [--lint oxc|biome]";
const extras = { python: ["lib"], rust: [], go: ["module", "purpose"], typescript: ["lint"] };

function parse(argv) {
	const found = { path: ".", lib: false, module: "", purpose: "HTTP", lint: "", positional: [], seen: [] };
	for (let index = 0; index < argv.length; index++) {
		const arg = argv[index];
		if (arg === "-h" || arg === "--help") {
			console.log(usage);
			process.exit(0);
		}
		if (arg === "--lib") {
			found.lib = true;
			found.seen.push("lib");
		} else if (["--path", "-p", "--module", "--purpose", "--lint"].includes(arg)) {
			const value = argv[++index];
			if (value === undefined) quit(`${arg} needs a value`);
			const key = arg === "-p" ? "path" : arg.slice(2);
			found[key] = value;
			found.seen.push(key);
		} else if (arg.startsWith("-")) quit(`unknown option ${arg}`);
		else found.positional.push(arg);
	}
	return found;
}

function quit(message) {
	console.error(`${message}\n${usage}`);
	process.exit(2);
}

/** Runs a tool, capturing its output; `missing` is true when the executable was not found. */
function tool(command, args, cwd) {
	const result = spawnSync(command, args, { cwd, encoding: "utf8" });
	return { ok: result.status === 0, missing: result.error?.code === "ENOENT", stderr: result.stderr ?? String(result.error ?? "") };
}

const write = (file, text) => {
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, text);
};
const touch = (file) => closeSync(openSync(file, "a"));

// ---------------------------------------------------------------- python

const PYTHON_TOOLS = `
[dependency-groups]
dev = [
    "basedpyright>=1.21",
    "pytest-cov>=5",
    "pytest>=8",
    "ruff>=0.8",
]

[tool.pytest.ini_options]
addopts = "-ra --strict-markers --strict-config"
testpaths = ["tests"]

[tool.basedpyright]
pythonVersion = "3.13"
typeCheckingMode = "all"
# The "unknown" family fires on every untyped third-party call; keep it quiet.
reportUnknownArgumentType = false
reportUnknownLambdaType = false
reportUnknownMemberType = false
reportUnknownParameterType = false
reportUnknownVariableType = false
reportImplicitOverride = false
reportMissingTypeStubs = false
reportUnnecessaryIsInstance = false
reportUnusedCallResult = false

[tool.ruff]
line-length = 120
target-version = "py313"

[tool.ruff.lint]
select = ["ALL"]
ignore = [
    "COM812",   # fights the formatter (trailing commas)
    "CPY001",   # no copyright header per file
    "ISC001",   # fights the formatter (implicit string concatenation)
    "D1",       # missing docstrings, too loud for a young project
    "FBT",      # boolean positional args are normal in CLIs
    "FIX",      # FIXME notes are tracked elsewhere
    "TD",       # TODO format rules
    "PLR2004",  # magic values, mostly test data
    "S101",     # pytest relies on assert
]

[tool.ruff.lint.pydocstyle]
convention = "google"

[tool.ruff.lint.per-file-ignores]
"tests/**/*.py" = ["S101", "PLR2004", "SLF001", "D", "ARG", "ANN"]
`;

const PYTHON_GITIGNORE = ["__pycache__/", "*.py[cod]", "*.so", ".venv/", "dist/", "*.egg-info/", ".coverage", "htmlcov/", ".basedpyright/", ".ruff_cache/", ""].join("\n");

const helloPy = (name) => `"""Entry point of ${name}."""

import sys


def main() -> None:
    """Say that the program runs."""
    _ = sys.stdout.write("Hello from ${name}!\\n")


if __name__ == "__main__":
    main()
`;

/** Drops the `[dependency-groups]` table that uv wrote, up to the next table header. */
function withoutDependencyGroups(text) {
	let dropping = false;
	const kept = text.split(/(?<=\n)/).filter((line) => {
		const head = line.trim();
		if (head.startsWith("[dependency-groups]")) {
			dropping = true;
			return false;
		}
		if (dropping && head.startsWith("[")) dropping = false;
		return !dropping;
	});
	return `${kept.join("").replace(/\n+$/, "")}\n`;
}

function python(name, dir, options) {
	const init = tool("uv", ["init", options.lib ? "--lib" : "--app", dir]);
	if (!init.ok) {
		console.error(init.missing ? "Error: uv not found. Install it: curl -LsSf https://astral.sh/uv/install.sh | sh" : `uv init failed: ${init.stderr}`);
		process.exit(1);
	}
	const manifest = join(dir, "pyproject.toml");
	writeFileSync(manifest, withoutDependencyGroups(readFileSync(manifest, "utf8")) + PYTHON_TOOLS);
	const added = tool("uv", ["add", "--dev", "basedpyright", "ruff", "pytest", "pytest-cov"], dir);
	if (!added.ok) console.error(`warn: uv add --dev failed; pyproject.toml lists the tools, run \`uv sync\` once uv can reach them:\n${added.stderr}`);
	mkdirSync(join(dir, "tests"), { recursive: true });
	touch(join(dir, "tests", "__init__.py"));
	writeFileSync(join(dir, ".gitignore"), PYTHON_GITIGNORE);
	const pkg = join(dir, "src", name.replaceAll("-", "_"));
	// uv greets with print(), which the rules of this very project refuse (T201).
	for (const entry of [join(dir, "main.py"), join(pkg, "__init__.py")]) {
		if (existsSync(entry) && readFileSync(entry, "utf8").includes('print("Hello from')) writeFileSync(entry, helloPy(name));
	}
	if (options.lib && existsSync(pkg)) touch(join(pkg, "py.typed"));
	console.log(`✓ Created: ${dir}`);
	console.log(`  cd ${name} && uv sync && uv run basedpyright . && uv run ruff check .`);
}

// ---------------------------------------------------------------- rust

const RUST_TOOLCHAIN = `[toolchain]
channel = "stable"
profile = "default"
components = ["rustfmt", "clippy", "rust-src"]
`;

const RUST_LINTS = `
[lints.rust]
elided_lifetimes_in_paths = "warn"
missing_debug_implementations = "warn"
missing_docs = "warn"
non_ascii_idents = "deny"
single_use_lifetimes = "warn"
trivial_numeric_casts = "warn"
unexpected_cfgs = { level = "deny", check-cfg = ["cfg(loom)"] }
unreachable_pub = "warn"
unsafe_op_in_unsafe_fn = "deny"
unused_lifetimes = "warn"
unused_must_use = "deny"

[lints.clippy]
# Whole groups first (priority -1), single lints below override them.
all = { level = "deny", priority = -1 }
cargo = { level = "warn", priority = -1 }
nursery = { level = "warn", priority = -1 }
pedantic = { level = "warn", priority = -1 }
allow_attributes = "deny"
allow_attributes_without_reason = "deny"
clone_on_ref_ptr = "warn"
dbg_macro = "deny"
expect_used = "deny"
indexing_slicing = "deny"
let_underscore_must_use = "deny"
mem_forget = "deny"
module_name_repetitions = { level = "allow" }
multiple_unsafe_ops_per_block = "deny"
must_use_candidate = { level = "allow" }
panic = "deny"
print_stderr = "warn"
print_stdout = "warn"
todo = "deny"
undocumented_unsafe_blocks = "deny"
unimplemented = "deny"
unwrap_used = "deny"
`;

const DENY = `[sources]
unknown-git = "deny"
unknown-registry = "deny"

[bans]
wildcards = "deny"
multiple-versions = "warn"

[advisories]
yanked = "deny"

[licenses]
allow = ["MIT", "Apache-2.0", "BSD-2-Clause", "BSD-3-Clause", "ISC", "Unicode-3.0", "Zlib"]
# Crates with publish = false have no license field to check.
private = { ignore = true }
`;

const MAIN_RS = `//! Program entry point.

use std::io::Write as _;

fn main() -> std::io::Result<()> {
    let mut out = std::io::stdout().lock();
    writeln!(out, "Hello, world!")
}
`;

const RUSTFMT = `edition = "2024"
max_width = 100
use_try_shorthand = true
use_field_init_shorthand = true
`;

function rust(name, dir) {
	const say = (text) => console.error(text);
	say(`Creating project ${name} at ${dir}`);
	const init = tool("cargo", ["init", dir, "--name", name]);
	if (init.missing) {
		say("Error: cargo not found. Install Rust via https://rustup.rs");
		process.exit(1);
	}
	if (!init.ok) {
		say(`cargo init failed:\n${init.stderr}`);
		process.exit(1);
	}
	writeFileSync(join(dir, "rust-toolchain.toml"), RUST_TOOLCHAIN);
	say("  wrote rust-toolchain.toml");
	const manifest = join(dir, "Cargo.toml");
	const edition = 'edition = "2024"\n';
	const text = readFileSync(manifest, "utf8");
	if (!text.includes(edition)) {
		say("Error: cargo did not make an edition 2024 package; Rust 1.85 or newer is needed");
		process.exit(1);
	}
	writeFileSync(manifest, text.replace(edition, `${edition}rust-version = "1.85"\npublish = false\n`) + RUST_LINTS);
	write(join(dir, "src", "main.rs"), MAIN_RS);
	say("  appended [lints] to Cargo.toml");
	writeFileSync(join(dir, "deny.toml"), DENY);
	say("  wrote deny.toml");
	writeFileSync(join(dir, "rustfmt.toml"), RUSTFMT);
	say("  wrote rustfmt.toml");
	say(`\nDone! cd ${dir} && cargo check`);
}

// ---------------------------------------------------------------- go

const GO_TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), "templates", "go");
// template file -> path inside the project; the .tmpl ones carry @@name@@, @@module@@ or @@short_purpose@@
const GO_FILES = [
	["golangci.yml.tmpl", ".golangci.yml"],
	["Taskfile.yml", "Taskfile.yml"],
	["editorconfig", ".editorconfig"],
	["gitignore", ".gitignore"],
	["ci.yml", ".github/workflows/ci.yml"],
	["run.go.tmpl", "internal/cmd/run.go"],
	["config.go.tmpl", "internal/config/config.go"],
	["main.go.tmpl", "cmd/server/main.go"],
	["AGENTS.md.tmpl", "AGENTS.md"],
	["README.md.tmpl", "README.md"],
];
const GO_FOLDERS = ["cmd/server", "internal/cmd", "internal/config", "internal/api", "internal/domain", "internal/obs", ".github/workflows"];

function go(name, dir, options) {
	const say = (text) => console.error(text);
	const module = options.module || name;
	const values = { name, module, short_purpose: options.purpose };
	for (const folder of GO_FOLDERS) mkdirSync(join(dir, folder), { recursive: true });
	const init = tool("go", ["mod", "init", module], dir);
	if (init.ok) say(`  ran go mod init ${module}`);
	else {
		say(`  warn go mod init failed (${init.stderr.trim() || "no go"}); writing fallback go.mod`);
		writeFileSync(join(dir, "go.mod"), `module ${module}\n\ngo 1.26\n`);
	}
	for (const [template, target] of GO_FILES) {
		const raw = readFileSync(join(GO_TEMPLATES, template), "utf8");
		write(join(dir, target), raw.replace(/@@(\w+)@@/g, (whole, key) => values[key] ?? whole));
		say(`  wrote ${target}`);
	}
	say(`\nDone! cd ${dir}`);
	say("  go get github.com/caarlos0/env/v11");
	say("  task        # fmt + lint + test");
}

// ---------------------------------------------------------------- typescript

const TS_TEMPLATES = join(dirname(fileURLToPath(import.meta.url)), "templates", "ts");
// template file -> path inside the project; the names are short because a path in the package has at most 100 bytes
const OXC_FILES = [
	["oxlintrc.json", ".oxlintrc.json"],
	["oxfmtrc.json", ".oxfmtrc.json"],
	...["index.js", "em-dash.js", "suppression.js", "LICENSE"].map((file) => [`plugin/${file}`, `lint/oxlint-plugin/${file}`]),
];
// The versions the templates were run with; JS plugins of oxlint are experimental, so an upgrade is tried first.
const OXC = { oxfmt: "0.83.0", oxlint: "1.98.0", "oxlint-tsgolint": "7.1.2000" };

/** The Biome configuration of a folder the new project goes into, or above it: such a workspace stays with Biome. */
function biomeAbove(start) {
	for (let at = resolve(start); ; at = dirname(at)) {
		const found = ["biome.json", "biome.jsonc"].map((file) => join(at, file)).find((file) => existsSync(file));
		if (found) return found;
		if (dirname(at) === at) return undefined;
	}
}

/** JSON as Biome and oxfmt format it: a list of plain values that fits stays on one line. */
const json = (value) => `${JSON.stringify(value, null, 2).replace(/\[\n\s+([^[\]{}]+?)\n\s+\]/g, (whole, items) => {
	const line = `[${items.replace(/\n\s+/g, " ")}]`;
	return line.length <= 80 ? line : whole;
})}\n`;

function typescript(name, dir, options) {
	if (options.lint && !["oxc", "biome"].includes(options.lint)) quit(`--lint takes oxc or biome, not ${options.lint}`);
	const workspace = biomeAbove(options.path);
	const lint = options.lint || (workspace ? "biome" : "oxc");
	const tools =
		lint === "oxc"
			? { check: "oxlint --type-aware --deny-warnings && oxfmt --check && tsc --noEmit && bun test", fix: "oxlint --fix && oxfmt", packages: OXC }
			: { check: "biome check . && tsc --noEmit && bun test", fix: "biome check --write .", packages: { "@biomejs/biome": "^2.6.0" } };
	const manifest = {
		name,
		version: "0.0.1",
		private: true,
		type: "module",
		scripts: {
			check: tools.check,
			"check:fix": tools.fix,
			dev: "bun --hot src/index.ts",
			start: "bun src/index.ts",
			test: "bun test",
		},
		// In the order oxfmt keeps a manifest in.
		dependencies: { hono: "^5.0.3", zod: "^4.0.0" },
		devDependencies: { "@types/bun": "latest", ...tools.packages, typescript: "^7.1.2" },
	};
	const compilerOptions = {
		// strictness
		strict: true,
		exactOptionalPropertyTypes: true,
		noUncheckedIndexedAccess: true,
		noFallthroughCasesInSwitch: true,
		noPropertyAccessFromIndexSignature: true,
		forceConsistentCasingInFileNames: true,
		// modules
		module: "ESNext",
		moduleResolution: "bundler",
		target: "ESNext",
		lib: ["ESNext"],
		types: ["bun-types"],
		esModuleInterop: true,
		isolatedModules: true,
		resolveJsonModule: true,
		verbatimModuleSyntax: true,
		// output (type check only, Bun runs the sources)
		noEmit: true,
		declaration: true,
		declarationMap: true,
		sourceMap: true,
		rootDir: "src",
		outDir: "dist",
		skipLibCheck: true,
	};
	const biome = {
		// The schema of the installed version, so an update of Biome never leaves the two apart.
		$schema: "./node_modules/@biomejs/biome/configuration_schema.json",
		files: { includes: ["**", "!**/dist"] },
		formatter: { enabled: true, indentStyle: "space", indentWidth: 2, lineWidth: 100 },
		assist: { actions: { source: { organizeImports: "on" } } },
		linter: {
			enabled: true,
			rules: {
				preset: "recommended",
				correctness: { noUnusedImports: "error", noUnusedVariables: "error", useExhaustiveDependencies: "warn" },
				suspicious: { noExplicitAny: "error" },
				style: { noNonNullAssertion: "error", noParameterAssign: "error", useConst: "error" },
				complexity: { noBannedTypes: "error", noExtraBooleanCast: "error", noUselessConstructor: "error", noUselessRename: "error", noVoid: "error" },
			},
		},
	};
	const entry = ['import { Hono } from "hono";', "", "export const app = new Hono();", "", 'app.get("/", (c) => c.json({ status: "ok" }));', "", "export default app;", ""].join("\n");
	const entryTest = [
		'import { expect, test } from "bun:test";',
		'import { app } from "./index";',
		"",
		'test("GET / says the service is up", async () => {',
		'  const answer = await app.request("/");',
		"  expect(answer.status).toBe(200);",
		'  expect(await answer.json()).toEqual({ status: "ok" });',
		"});",
		"",
	].join("\n");
	mkdirSync(join(dir, "src"), { recursive: true });
	writeFileSync(join(dir, "package.json"), json(manifest));
	writeFileSync(join(dir, "tsconfig.json"), json({ compilerOptions, include: ["src/**/*.ts"], exclude: ["node_modules", "dist"] }));
	if (lint === "biome") writeFileSync(join(dir, "biome.json"), json(biome));
	else for (const [template, target] of OXC_FILES) write(join(dir, target), readFileSync(join(TS_TEMPLATES, template), "utf8"));
	writeFileSync(join(dir, "src", "index.ts"), entry);
	writeFileSync(join(dir, "src", "index.test.ts"), entryTest);
	writeFileSync(join(dir, ".gitignore"), ["node_modules/", "dist/", "*.tsbuildinfo", ".env", ".env.*", ""].join("\n"));
	console.log(`✓ Created: ${dir}`);
	console.log(lint === "oxc" ? "  lint: oxlint (type-aware with oxlint-tsgolint) and oxfmt" : `  lint: Biome${workspace && !options.lint ? `, as the workspace already uses it (${workspace})` : ""}`);
	console.log(`  cd ${name} && bun install && bun run check`);
}

// ---------------------------------------------------------------- main

const options = parse(process.argv.slice(2));
const [language, name, ...rest] = options.positional;
if (language === undefined || name === undefined) quit("a language and a project name are required");
if (rest.length > 0) quit(`unexpected argument ${rest[0]}`);
const builders = { python, rust, go, typescript };
if (!Object.hasOwn(builders, language)) quit(`unknown language ${language}`);
const foreign = options.seen.find((key) => key !== "path" && !extras[language].includes(key));
if (foreign !== undefined) quit(`--${foreign} does not apply to ${language}`);

// rust and typescript report absolute folders, python and go the joined path, as their originals did
const dir = language === "rust" || language === "typescript" ? resolve(options.path, name) : join(options.path, name);
if (existsSync(dir)) {
	console.error(`Error: ${dir} already exists`);
	process.exit(1);
}
builders[language](name, dir, options);
