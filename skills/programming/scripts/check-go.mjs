#!/usr/bin/env node
// Text-level strict rules for Go sources, part of the `programming` skill.
//   node check-go.mjs <file.go> [file.go ...]
// A line scan only; golangci-lint, nilaway and `go test -race` cover the semantic side.
//
// Rule id                 Reported when                                     Where it applies
// silent-err              a line is `_ = err`                               not in _test.go
// panic-in-lib            panic( is called                                  not in _test.go, not in package main
// log-fatal-in-lib        log.Fatal / log.Panic (plain, f or ln)            not in _test.go, not in package main
// no-init-func            `func init() {` starts a line                     everywhere
// time-sleep              time.Sleep(                                       not in _test.go
// ctx-background-in-lib   context.Background()                              not in _test.go, not in package main
// old-interface-empty     interface{} (write `any`, Go 1.18+)               everywhere
// fmt-print-in-lib        fmt.Print / fmt.Println / fmt.Printf              not in _test.go, not in package main
// nolint-no-reason        //nolint without `//nolint:linters // reason`     everywhere
// todo-no-owner           TODO / FIXME / XXX without (#issue), @owner or [  everywhere
// oversized-file          more than 250 lines of code                       everywhere; waived by
//                         `// allow: SIZE_OK — <reason>` in the first 10 lines
//
// Line comments are cut before the code checks (block comments are not understood). A line that carries
// `// no-excuse-ok: <reason>` is skipped whole. Generated files (*.pb.go, *.connect.go, *.gen.go, *_string.go,
// or a `// Code generated ... DO NOT EDIT.` line among the first 5) are skipped, as are arguments that are not .go files.
// The package clause is looked up in the first 5 lines. Exit status: 0 clean, 1 findings, 2 no arguments.
import { existsSync, readFileSync, statSync } from "node:fs";
import { sizeProblem } from "./file-size.mjs";

const files = process.argv.slice(2);
if (files.length === 0) {
	console.error("usage: check-go.mjs <file.go> [file.go ...]");
	process.exit(2);
}

const GENERATED_SUFFIXES = [".pb.go", ".connect.go", ".gen.go", "_string.go"];
const GENERATED_MARK = /^\/\/ Code generated .* DO NOT EDIT\.$/;
let total = 0;

function scan(file, text) {
	const report = (line, rule, message) => {
		console.error(`::error file=${file},line=${line}::[${rule}] ${message}`);
		total++;
	};
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	const head = lines.slice(0, 5);
	if (head.some((line) => GENERATED_MARK.test(line))) return;
	const size = sizeProblem(text);
	if (size !== undefined) report(1, "oversized-file", size);
	const production = !file.endsWith("_test.go");
	const library = production && head.find((line) => line.startsWith("package ")) !== "package main";

	lines.forEach((line, index) => {
		if (/\/\/\s*no-excuse-ok:\s*.+/s.test(line)) return;
		const at = index + 1;
		const cut = line.indexOf("//");
		const code = cut === -1 ? line : line.slice(0, cut);

		if (production && (/^\s*_\s*=\s*err\s*$/.test(code) || /^\s*_\s*=\s*err\s*[^a-zA-Z0-9_].*$/s.test(code))) {
			report(at, "silent-err", "`_ = err` throws the error away; handle it");
		}
		if (library && (/[^a-zA-Z0-9_]panic\(/.test(code) || /^\s*panic\(/.test(code))) {
			report(at, "panic-in-lib", "panic outside package main and tests; return an error");
		}
		if (library && /log\.(Fatal|Panic)(f|ln)?\(/.test(code)) {
			report(at, "log-fatal-in-lib", "log.Fatal/log.Panic outside package main; return an error");
		}
		if (/^func\s+init\(\)\s*\{/.test(code)) {
			report(at, "no-init-func", "init() hides global state and hurts tests; use an explicit constructor");
		}
		if (production && /time\.Sleep\(/.test(code)) {
			report(at, "time-sleep", "time.Sleep in production code; wait on a ticker or timer together with ctx");
		}
		if (library && /context\.Background\(\)/.test(code)) {
			report(at, "ctx-background-in-lib", "context.Background() outside package main; take ctx as a parameter");
		}
		if (/interface\{\}/.test(code)) {
			report(at, "old-interface-empty", "write `any`, not `interface{}` (Go 1.18+)");
		}
		if (library && /fmt\.(Print|Println|Printf)\(/.test(code)) {
			report(at, "fmt-print-in-lib", "fmt.Print* in a library; log through slog instead");
		}
		if (/\/\/nolint(:|$| )/.test(line) && !/\/\/nolint:[a-zA-Z0-9_,-]+\s+\/\/\s*\S/.test(line)) {
			report(at, "nolint-no-reason", "//nolint must name its linters and add `// reason` after them");
		}
		if (/(TODO|FIXME|XXX)(\s|:)/.test(line) && !/(TODO|FIXME|XXX).*[(@[]/s.test(line)) {
			report(at, "todo-no-owner", "TODO/FIXME needs an (#issue) or @owner");
		}
	});
}

for (const file of files) {
	if (!existsSync(file) || !statSync(file).isFile() || !file.endsWith(".go")) continue;
	if (GENERATED_SUFFIXES.some((suffix) => file.endsWith(suffix))) continue;
	scan(file, readFileSync(file, "utf8"));
}

if (total > 0) {
	console.error(
		[
			"",
			`check-go: ${total} violation(s). Then also run:`,
			"  gofumpt -l .",
			"  golangci-lint run --timeout 5m ./...",
			"  nilaway ./...",
			"  go test -race -shuffle=on -count=1 ./...",
		].join("\n"),
	);
	process.exit(1);
}
console.log(`check-go: no-excuse rules passed for ${files.length} file(s).`);
