# Test discipline

Read this before you add, change or review a test. It applies to every language the skill covers.

## Axiom 6: a test counts only if it can fail

Tests record how the system is meant to behave. A test that cannot go red for any regression records nothing.

- **Read first.** Before touching an area, open the tests that cover it. Ask three things: do they state the intent, do they reach the path you are about to change, and are they green right now?
- **A wrong test is a finding.** If a test looks wrong before your change, report it. Never edit it until it passes.
- **Reproduce, then fix.** A bug gets reproduced before anyone touches the code.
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

**Over-mock check:** a test that breaks when the implementation changes but the behavior stays the same has too many mocks. Remove the mock and assert on outputs you can observe.

## Four properties every suite needs

- **Accurate.** The test fails for the bug in its name and for no other reason. Do not couple it to formatting, ordering, whitespace or fields it does not care about. Check the contract, not a full dump.
- **Efficient.** On a developer laptop the full unit suite finishes in under 30 seconds and the full integration suite in under 5 minutes. Past those limits, profile and split: fast tests run on every save, slow tests run on push.
- **Deterministic.** No `sleep`. No dependence on the wall clock or on test order; turn on random order (`-shuffle=on`, pytest-randomly, the vitest random seed). Inject a `Clock`. Wait on the event instead of polling for it. A flake caused by timing is a bug in the code, not a quirk of the test.
- **Isolated.** Each test starts from a known fixture and cleans up after itself: `t.TempDir()`, `t.Setenv()`, a rolled-back transaction for database tests. If two tests pass alone but fail together, a fixture leaks; fix that at once.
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
