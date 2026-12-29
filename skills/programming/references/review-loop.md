# Post-write review loop

Run this loop **every time** you finish writing code or make a substantive edit, and before you report the task as done. There are no exceptions.

## 1. Measure

Count pure LOC (no blank lines, no line comments) for each file you created or changed:

```bash
awk '!/^[[:space:]]*$/ && !/^[[:space:]]*(\/\/|#|--)/' <file> | wc -l
```

Then run the checker this skill ships for the language (`<skill>` is the folder of this skill). Each one also reports files with more than 250 lines of code. The four that read a language know block comments, so their number can be lower than the count above:

```bash
python3 <skill>/scripts/check-python.py <changed paths>        # Python (uv run works too)
node <skill>/scripts/check-rust.mjs <changed files>            # Rust
node <skill>/scripts/check-typescript.mjs <changed paths>      # TypeScript
node <skill>/scripts/check-go.mjs <changed files>              # Go
node <skill>/scripts/check-test-junk.mjs <changed test files>  # tests in any of them
```

## 2. Read the number

| Pure LOC | Status | What you must do |
|---|---|---|
| 200 or less | Healthy | Carry on. |
| 200 to 250 | **Warning band** | Say so in your reply. If the next edit will add lines, propose a split. |
| over 250 | **DEFECT** | Add no new lines to the file. Refactor now: split off the unit you are touching first. The only exceptions are a rare `SIZE_OK` marker or a pure data table. |

## 3. Review the design

Do this every time, even for an 80-line file. Answer each question in your reply before you call the work done.

1. **One job?** Can you say what the file owns in a short noun phrase? If you need "and", split it.
2. **Clean boundary?** Was untrusted input parsed into a typed value where it entered? Or does `dict[str, Any]`, `serde_json::Value` or `unknown` travel past the boundary? Fix the second case.
3. **Variants matched exhaustively?** Is there any `if`/`elif`/`else`, `switch` lacking `assertNever`, or `match` lacking `assert_never` that discriminates on an enum or tagged type? Rewrite it as an exhaustive match.
4. **Escape hatches?** Look for `Any`, `# type: ignore`, `unwrap`, `expect` outside tests, numeric `as` casts, `!`, `@ts-ignore`, `@ts-expect-error`, or a Rust `#[allow]` where `#[expect(lint, reason)]` belongs. Fix the type, or explain the case in a comment.
5. **Defensive code?** Any null check, `try/except` or `isinstance` that guards a value the types already prove? Delete it.
6. **One-off helpers?** Any function, class or trait with a single caller that will never get a second one? Inline it. Axiom 0 should have stopped it before writing; this question is the safety net.
7. **Tests?** Would some test fail if this commit were reverted? Did you see each new or reshaped test go red for a break in its code, and is none of them a kind from `references/junk-tests.md`? See `references/testing.md`.
8. **Too many parameters?** Does a function you wrote or changed take more than 3 parameters, or hide them in a dict, kwargs, `...args` or a throwaway options object? Group related ones into a typed value object. See `references/code-smells.md`, section Smell 2.
9. **Checking a destructive action again?** After a delete, remove or clear, did you query again to "confirm"? After a setter, did you call the getter to "verify"? Delete that check; the contract of the operation is the proof. See `references/code-smells.md`, section Smell 3.
10. **Negative names?** Is a variable, function or flag named for a missing quality (`isNotValid`, `noErrors`, `DisableX`) where a positive name (`isValid`, `isClean`, `EnableX`) works? Rename it and flip the branch. See `references/code-smells.md`, section Smell 4.
11. **Logging?** If you touched log lines, logger setup or error boundaries: did you follow what the project already does, including not logging at all? Does each new line take its level from its consumer, sit at a decision point, and keep a stable message with data in fields? See `references/logging.md`.

**Fix every failing answer before you declare the work done.** This loop separates code that compiles from code that is correct.

## 4. Refactor through the right skill

- **Use the `refactor` skill** when any smell from `references/code-smells.md` fires (over 250 LOC, more than 3 parameters, a redundant check after a destructive action, negative naming), or when step 3 found more than two problems. Follow its safe protocol: codemap, plan, edits driven by `code_references` / `code_rename` / `code_diagnostics`, and a test run after every step. Never improvise a refactor in a hurry; that skill exists so behavior survives while the structure changes.
- **Use the `remove-ai-slops` skill** when you inherit a branch full of AI-written patterns: broad `except`, needless null checks, vague TODOs, oversized modules, dead helpers, junk tests, re-checks after actions. It pins regression tests first, then cleans the branch by category.

Neither skill is cosmetic. They are how you recover from the smells this loop exists to catch.

## Companion skills

| When | Load | Why |
|---|---|---|
| A smell from `references/code-smells.md` fires (over 250 LOC, more than 3 parameters, redundant verification), the review loop finds 2 or more problems, or the user asks to "reshape this", "extract this" or "clean this up" | the `refactor` skill | A multi-step refactor driven by a codemap, using `code_*` tools and running tests after each step. Structural changes are never improvised. |
| A recent branch holds AI-written patterns (broad except, dead helpers, vague comments, oversized files, redundant post-action checks), or the user says "remove slop", "clean AI code" or "deslop" | the `remove-ai-slops` skill | Tests get pinned FIRST, then cleanup runs by category in parallel, then quality gates. Behavior does not change. |
| Rust code touches `unsafe`, `*mut`, `*const`, `MaybeUninit`, FFI, `unsafe impl Send/Sync` or a hand-written lock-free primitive | `references/rust-ub/` (read every file) | The full UB taxonomy and the Miri escalation ladder. No `unsafe` block ships before it passes Miri Level 3: strict provenance, symbolic alignment and preemption. |
