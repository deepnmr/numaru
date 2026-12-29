#!/usr/bin/env node
// Text-level strict rules for Rust sources, part of the `programming` skill.
//   node check-rust.mjs <file.rs> [file.rs ...]
// Only what a line-by-line scan can see lives here; clippy, miri and nextest own the semantic checks.
//
// Rule id                   What it reports
// unwrap, expect            .unwrap() / .expect( outside tests; waived when the line above is
//                           #[expect(clippy::unwrap_used | clippy::expect_used, reason = "...")]
// placeholder-macro         todo! unimplemented! unreachable! unreachable_unchecked!
// box-dyn-error             Box<dyn Error> outside tests
// lib-panic                 panic!( in library files (src/lib.rs, src/**/mod.rs, src/*.rs but not main.rs or src/bin/)
// discarded-result          `let _ = f(...)`; waived by #[expect(clippy::let_underscore_must_use, reason = "...")] above
// blocking-in-async         thread::sleep, std::fs::, reqwest::blocking::, .blocking_{recv,send,lock,read,write}()
//                           inside an async fn or async block
// unsafe-no-safety-comment  `unsafe {` with no `// SAFETY:` on that line or the 5 lines before it
// allow-attribute           #[allow(...)] or #![allow(...)]
// expect-without-reason     #[expect(...)] with no `reason =` within its first 4 lines
// oversized-file            more than 250 lines of code; waived by `// allow: SIZE_OK — <reason>` in the first 10 lines
// narrowing-as-cast         a wide integer `as` a narrower one (heuristic; clippy::cast_possible_truncation is exact)
//
// Test code (tests/, benches/, examples/, build.rs, *_test.rs, #[cfg(test)] blocks) is exempt from the first seven.
// Exit status: 0 clean, 1 findings, 2 no arguments. Arguments that are not existing .rs files are skipped.
import { existsSync, readFileSync, statSync } from "node:fs";
import { sizeProblem } from "./file-size.mjs";

const files = process.argv.slice(2);
if (files.length === 0) {
	console.error("usage: check-rust.mjs <file.rs> [file.rs ...]");
	process.exit(2);
}

const TEST_PATH = [/\/tests\//, /\/benches\//, /\/examples\//, /\/build\.rs$/, /_test\.rs$/, /^tests\//, /^benches\//, /^examples\//];
const ASYNC_START = /(^|[^A-Za-z0-9_])async(\s+(move\s*)?\{|\s+(unsafe\s+)?fn\s)/;
const BLOCKING = /(thread::sleep\(|std::fs::|reqwest::blocking::|\.blocking_(recv|send|lock|read|write)\()/;
const NARROWING = /(u16|u32|u64|u128|usize|i16|i32|i64|i128|isize)\s+as\s+(u8|u16|u32|i8|i16|i32)([^A-Za-z0-9_]|$)/;
const waivedBy = (lint) => new RegExp(`#\\[expect\\(clippy::${lint},.*reason`);

/** A file whose panics count as library panics (same shape as the shell globs `*\/src/...`). */
function isLibraryFile(file) {
	if (file.endsWith("/src/lib.rs") || /\/src\/.*\/mod\.rs$/.test(file)) return true;
	return /\/src\/.*\.rs$/.test(file) && !file.endsWith("/src/main.rs") && !file.includes("/src/bin/");
}

/** Tracks a region that starts on a marker line and ends once the braces opened after it are closed. */
function braceRegion() {
	const state = { inside: false, depth: 0, opened: false };
	return {
		enter() {
			Object.assign(state, { inside: true, depth: 0, opened: false });
		},
		get inside() {
			return state.inside;
		},
		step(opens, closes) {
			if (!state.inside) return;
			state.depth += opens - closes;
			if (opens > 0) state.opened = true;
			if (state.opened && state.depth <= 0) state.inside = false;
		},
	};
}

const count = (text, char) => text.split(char).length - 1;
let total = 0;

function scan(file) {
	const report = (line, rule, message) => {
		console.error(`::error file=${file},line=${line}::[${rule}] ${message}`);
		total++;
	};
	const text = readFileSync(file, "utf8");
	const size = sizeProblem(text, { multiline: "" });
	if (size !== undefined) report(1, "oversized-file", size);
	const lines = text.split("\n");
	if (lines.at(-1) === "") lines.pop();
	const testFile = TEST_PATH.some((pattern) => pattern.test(file));
	const library = isLibraryFile(file);
	const cfgTest = braceRegion();
	const asyncBody = braceRegion();

	lines.forEach((line, index) => {
		const at = index + 1;
		const above = index > 0 ? lines[index - 1] : "";
		const cut = line.indexOf("//");
		const code = cut === -1 ? line : line.slice(0, cut);
		const opens = count(code, "{");
		const closes = count(code, "}");

		if (/#\[cfg\(test\)\]/.test(line)) cfgTest.enter();
		cfgTest.step(opens, closes);
		if (!asyncBody.inside && ASYNC_START.test(code)) asyncBody.enter();
		const inAsync = asyncBody.inside;
		asyncBody.step(opens, closes);

		if (!testFile && !cfgTest.inside) {
			if (/\.unwrap\(\)/.test(code) && !waivedBy("unwrap_used").test(above)) {
				report(at, "unwrap", '.unwrap() outside tests; use ?, ok_or or let-else, or keep a proven invariant as .expect() under #[expect(clippy::expect_used, reason = "...")]');
			}
			if (/\.expect\(/.test(code) && !waivedBy("expect_used").test(above)) {
				report(at, "expect", '.expect() outside tests; use ?, or put #[expect(clippy::expect_used, reason = "...")] on the line above for a proven invariant');
			}
			if (/(todo!|unimplemented!|unreachable!|unreachable_unchecked!)/.test(code)) {
				report(at, "placeholder-macro", "placeholder macro (todo!/unimplemented!/unreachable!) left in committed code");
			}
			if (/Box<dyn\s+Error/.test(code)) {
				report(at, "box-dyn-error", "Box<dyn Error> outside tests; applications use anyhow::Error, libraries a thiserror enum");
			}
			if (library && /panic!\(/.test(code)) report(at, "lib-panic", "panic!() inside library code; return a Result");
			if (/let\s+_\s*=\s*[^;]*\(/.test(code) && !waivedBy("let_underscore_must_use").test(above)) {
				report(at, "discarded-result", "`let _ = call()` throws the result away; propagate or handle the error, and log it on best-effort paths");
			}
			if (inAsync && BLOCKING.test(code)) {
				report(at, "blocking-in-async", "blocking call in async code; switch to tokio::time::sleep, tokio::fs or the async client, or wrap it in spawn_blocking");
			}
		}

		if (/unsafe\s*\{/.test(code) && !/\/\/\s*SAFETY:/.test(lines.slice(Math.max(0, index - 5), index + 1).join("\n"))) {
			report(at, "unsafe-no-safety-comment", "unsafe block with no // SAFETY: comment on it or in the 5 lines before");
		}
		if (/#!?\[allow\(/.test(code)) {
			report(at, "allow-attribute", '#[allow(...)] found; write #[expect(lint, reason = "...")] so the waiver breaks once the lint stops firing');
		}
		if (/#!?\[expect\(/.test(code) && !/reason\s*=/.test(lines.slice(index, index + 4).join("\n"))) {
			report(at, "expect-without-reason", '#[expect(...)] lacks reason = "..." saying why the lint does not apply');
		}
		if (NARROWING.test(code)) {
			report(at, "narrowing-as-cast", "`as` may narrow this integer; convert with TryFrom / try_into() instead");
		}
	});
}

for (const file of files) {
	if (!existsSync(file) || !statSync(file).isFile() || !file.endsWith(".rs")) continue;
	scan(file);
}

if (total > 0) {
	console.error(
		[
			"",
			`check-rust: ${total} violation(s). Clear them before calling the work finished.`,
			"",
			"After that, pass the whole cargo gate:",
			"  cargo fmt --all -- --check",
			"  cargo clippy --all-targets --all-features -- -D warnings",
			"  cargo nextest run --all-targets --all-features && cargo test --doc",
			"  cargo +nightly miri nextest run --all-features    # when unsafe code changed",
			"  cargo machete",
			"  cargo deny check",
		].join("\n"),
	);
	process.exit(1);
}
console.log(`check-rust: no-excuse rules passed for ${files.length} file(s).`);
