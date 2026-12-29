# Test discipline

Read this before you add, change, review or delete a test, and before you decide that a change needs one. It applies to every language the skill covers. `references/junk-tests.md` lists the tests this file tells you not to write.

## Four questions before you write one

If one of them has no answer, do not write the test yet.

1. **What does it guard?** A behavior somebody can observe, a rule that always holds, or a promise to others. Put it into the name.
2. **Which mistake turns it red?** Name an edit to the code that a colleague could really make. If you find none, it cannot fail or only repeats the change.
3. **Why does no test notice that mistake today?** Each promise has one main test, at the strongest border. Add a row to its table or use its fixture before you write a near copy, a copy in another package, or a replay through a wrapper.
4. **Does the code need a door that only this test uses?** An export, flag, getter, reset or wrapper without a caller in production means: test at the real border instead.

## Axiom 6: a test counts only if it can fail

Tests record how the system is meant to behave. A test that cannot go red for any regression records nothing.

- **Read first.** Before touching an area, open the tests that cover it. Ask three things: do they state the intent, do they reach the path you are about to change, and are they green right now?
- **A wrong test is a finding.** If a test looks wrong before your change, report it. Never edit it until it passes.
- **Red before your change** is a fault in the product: repair it where it is made, or report it. Red because of your change means the code or the test is repaired. Neither is deleted or bent to get on.
- **Reproduce, then fix.** A bug gets reproduced before anyone touches the code, and it fails for the reason you expect. A test that is already red for it will do.
- **The run is the proof.** Running the changed code proves the change. Add a test only when both hold: the repository already keeps tests for this kind of behavior, and a regression would slip through without one. Size it like the tests next to it. It must never just restate the diff.

## The pyramid

If the repository has these levels, test at the cheapest level that can still see the behavior.

| Level | How many | What it proves | Time budget |
|---|---|---|---|
| **Unit** | many | A pure function is correct for every input class that matters: the happy path, edges, boundaries, error paths. | under 10 ms per test |
| **Integration** | some | The real adapter talks to the real downstream (database, queue, HTTP service) through `testcontainers`, `httptest` or similar. A unit test dressed up as integration is not one. | under 1 s per test |
| **E2E scenario** | few | One story per outcome a user can see. Start the binary or the whole app and drive it through the surface users touch (HTTP route, CLI call, TUI keys). Check the outcome a user would observe, never internal state. | seconds; runs on CI |

An outcome a user can see stays unverified until something has driven it through that real surface. A green unit suite is no substitute.

## Structure and names

Every test, at every level, has three blocks:

```
Given: fixtures and preconditions are in place
When:  exactly one action under test happens
Then:  the outcome of that action is observed, and nothing else
```

- Exactly one `When`. Two actions means two tests.
- `Then` checks only what the `When` changed. Leave unrelated invariants to other tests.
- Name tests `Test_<Behavior>_when_<Condition>`, or use the idiom of the language: `it("<does X> when <Y>")` in TypeScript, `#[test] fn behavior_when_condition` in Rust.

## Mocks come last

Pick the first option on this list that works:

1. **The real object.** Fine whenever it builds in under 1 ms: value objects, most domain types, pure functions.
2. **An in-memory fake.** A genuine implementation of the interface on top of a map or slice, for stores, caches and queues. The fake needs a test of its own showing it acts like the real thing.
3. **A testcontainer or sandbox.** Real Postgres, real Redis, real S3-compatible storage (MinIO) through `testcontainers`. Slower, but it tells the truth.
4. **A fake at the HTTP level.** `httptest.Server` in Go, `respx` in Python, `msw` in TypeScript. Fake the wire, not the SDK.
5. **A mock.** Only if options 1 to 4 really cannot work: the clock, randomness, a third-party SaaS without a sandbox. Mock the smallest seam you can, never a whole service. A mock that hands back whatever the test asks for is circular and proves nothing.

A list that decides what is let through is tested with the real list, imported from the code, never with a copy.

**Over-mock check:** a test that breaks when the implementation changes but the behavior stays the same has too many mocks. Remove the mock and assert on outputs you can observe.

## Four properties every suite needs

- **Accurate.** The test fails for the bug in its name and for no other reason. Do not couple it to formatting, ordering, whitespace or fields it does not care about. Check the contract, not a full dump.
- **Efficient.** On a developer laptop the full unit suite finishes in under 30 seconds and the full integration suite in under 5 minutes. Past those limits, profile and split: fast tests run on every save, slow tests run on push.
- **Deterministic.** No `sleep`. No dependence on the wall clock or on test order; turn on random order (`-shuffle=on`, pytest-randomly, the vitest random seed). Inject a `Clock`. Wait on the event instead of polling for it: subscribe **before** you start the action, then wait with a limit that fails with a message. The limit is a fuse, not the way to wait. A flake caused by timing is a bug in the code, not a quirk of the test.
- **Isolated.** Each test starts from a known fixture and cleans up after itself: `t.TempDir()`, `t.Setenv()`, a rolled-back transaction for database tests. If two tests pass alone but fail together, a fixture leaks; fix that at once. Do not hide it behind an order, `.only`, `.skip` or a process of its own.
  - Isolation also holds **between processes**. Anything shared by the whole suite, such as sandbox or cache roots at a fixed temp path, hardcoded listen ports or container names, gets a per-run namespace (`mktemp`, port `0` or another ephemeral port, generated names). Then two checkouts or worktrees can run the suite at the same time without colliding.
  - A fixed shared path works on a machine with one checkout and produces flakes on a workstation where several agents run. You can recognize it when each run fails a different test.

## Never assert prompt prose

**Banned, without exception: a test may not check natural-language prompt text.** All of these are fake coverage:

- `expect(prompt).toContain("based on GPT-5.6")`
- `not.toContain("old wording")`
- `toMatchSnapshot()` on prose
- grepping for a fragment of a sentence

Such a test stays green while the behavior it claims to protect breaks. Then it blocks every honest rewording until someone updates the pinned string. Reviewers must block it at HIGH severity. Deleting it fixes the suite; it does not lose coverage. "A test nearby already does this" is no defense: that nearby test is the problem, not a convention to follow.

Assert only things a machine reads:

- **The routing decision of the builder.** For example `expect(getPromptSource(model)).toBe("gpt-5-6")`. Never the sentence that decision produces.
- **A structural token the runtime dispatches on.** A tool name, a tag such as `<agent-identity>`, a field from parsed frontmatter.
- **A condition the code enforces.** Skill loaded means tool present; `verbose=false` means directive absent.
- **A trigger fragment in a parsed frontmatter `description`** that a router reads to dispatch, whether that router is code or an LLM picking skills. Pin only the smallest fragment that carries the routing decision, never the style prose around it. Such a pin lets a later rewrite change every sentence around it and still proves the routing contract held.

When no machine reads the text, there is no seam. Write no test and say so in the PR; prose is guarded by review.

**Delegating test work.** When you hand test writing to a `task`, describe the behavior the test has to tell apart (for example "fails if override precedence breaks"). Never give the child a finished assertion string, a prompt fragment or a marker to copy. If the mechanism you prescribe is wrong, the child builds it faithfully, and the mistake ships with a green suite.

## After writing: test the test

A test has earned its place once you have seen it fail.

First let the script look for what a text search can see (it knows JavaScript, TypeScript, Python, Rust and Go): `node <skill>/scripts/check-test-junk.mjs <test files>`. A line that is right all the same gets a comment with the rule and the reason: `// test-junk-ok: fixed-sleep the debounce itself is tested`.

Then, for each test you wrote or reshaped:

1. **Break the code it is about**, as `references/junk-tests.md` describes. `node <skill>/scripts/mutation-proof.mjs` makes the change, runs the tests and puts the file back.
2. **Red? Read why.** The message must name the mistake. A loose pattern also matches some other error, and a fake that fails in its own way stays red with the repair in place.
3. **Still green?** One of four things: the assertion is empty, so repair it; the break changes nothing anybody can see, so break something else; a second rule leads to the same result, so choose an input that only this rule decides and assert the reason; or the code you broke does nothing, so delete that code.
4. **The file is back as it was**, and no break is ever committed.

Assertions that look strict and are not:

| Passes with the mistake in place | Because | Assert instead |
|---|---|---|
| expected value taken from the output | the output is compared with itself | a value worked out from the input of the test |
| override equal to the default | nobody sees which one won | values that all differ |
| `>= n` or `> 0` over things that are made one by one | one may be lost | the exact set |
| a count after duplicates were dropped, with identical duplicates | losing all of them gives the same number | different contents, and which one stayed where |
| the arguments given to another program | says nothing about what it did with them | run the real thing and assert its state, beside a case without the argument |
| a counter or filter for a value that never occurs | zero equals zero | count the operation itself |
| a copy of the component, its settings or its list | the shipped one may be broken | import the real one |
| a time limit as proof of speed or of work in the background | small fixtures are fast either way | measure under real load; let the unit test check behavior |
| a fallback that was not forced | the usual error path has the same effect | force it, and assert the reason that is recorded |

## Rejected patterns

| Pattern | Why it is useless | What to do instead |
|---|---|---|
| The test restates the change: it pins a constant, a string, a rename or a call | No regression can make it fail. It certifies the diff, not the behavior. | Running the code is the proof. Delete the test. |
| One giant test with 12 assertions | The first failure hides the other 11. | Split along the `Then` clauses, one kind of assertion per test. |
| Every collaborator is mocked | It passes no matter what the real code does. | Use a fake or the real object. Mock only what truly cannot be used. |
| `time.sleep(0.1)` to "let it finish" | It will flake. | Wait on the completion signal with a bounded await. |
| Snapshots for everything | They freeze formatting, not behavior. | Snapshot *structure* (CLI help, JSON shape); assert *behavior*. |
| Deleting a failing test to "unblock CI" | That deletes a bug report. | Fix the code or fix the test. Never delete to make it quiet. |
| `assert result is not None` and nothing more | It passes when the result is garbage. | Assert the *value*, not that something exists. |
| The expected value is computed from the output under test, e.g. `expect(config.prompt).toBe(getPrompt(config.model))` when the criterion is about `config.prompt` | It compares a projection of the output with itself, so it passes even if the artifact was built from the wrong input. | Compute the expectation from the *input* of the test: `expect(config.prompt).toBe(getPrompt(inputModel))`, using a known-good builder fed the fixture input, or assert a stable routing decision of the builder. |
| An override or precedence fixture equals its fallback (the override is the system default) | The assertion passes whether or not the override was honored, so precedence is never tested. | Every value the code must pick, keep or override must differ from its fallback. Prove it: force the regression the test names, watch it fail, then revert. |
| One happy-path E2E and no edges | Most bugs live at the edges. | Edges belong in unit tests, but keep at least one E2E that walks an error path. |
