# Checking the order of steps with TLA-ts

A test runs one order of events. When a second caller, a cancel, a retry, a time limit, a close or a reconnect can come between two steps of one operation, the order that breaks is rarely the one the test happens to run. TLA-ts (`npx tla`, MIT, by Aiden Bai) turns a small TypeScript model into TLA+ and checks every order of its steps; when a rule breaks it prints the shortest order that breaks it. It runs on Node 24 and needs no Java.

`LIB` is `third-party/programming/tla-ts` beside the folder `skills`: in the absolute path of this file put `third-party/programming/tla-ts` in place of `skills/programming/references/tla.md`. It holds pages of the TLA-ts documentation and the project's own skill, unchanged, for version 0.0.36 (commit 1a2e247). Read `LIB/state-and-actions.md` and `LIB/types-and-bounds.md` before the first model, and `LIB/limits.md` before you trust a pass. The installed version wins over the pages: `npx tla -help`.

## When

Model it when two steps of one operation can be separated by something else and the result depends on the order: a check and the act it guards, a read and the write that uses it, a queue drained while it is closed, a save cut short by a cancel. Code with one caller and no gap (no await, no lock released, no message in between) needs no model; a pass there says nothing. Otherwise say in the reply why nothing can come between the steps.

## The model

One file `specs/tla/<what>.tla.ts`, 30 to 150 lines, without imports.

- Top-level `let` values are the state. Each exported function is one step that runs without interruption; a guard at its start (`if (...) return`) says when it may run. Each parameter takes every value of its type, so give it a union of literals (`type Caller = "a" | "b"`).
- An exported function without parameters that returns a boolean is a rule; it is checked in every reachable state.
- A step is what runs uninterrupted in the real program. JavaScript, TypeScript, Python asyncio: the code between two `await`s; an exported `async` function counts as one step and hides the race. Threads and Go: one access to shared state, or the stretch a lock covers. Rust: what one lock guard covers, or the code up to the next `.await`.
- Write above each step which real function and which lines it stands for.
- Bound every counter, queue and retry; a `number` takes only -3 to 3 (see `LIB/types-and-bounds.md`).

```ts
// Two callers of refreshToken() in src/auth.ts: the check of `inFlight` comes before the await, the start after it.
type Caller = "a" | "b";
let inFlight = false;
let step = { a: 0, b: 0 };
let sawBusy = { a: false, b: false };
let refreshes = 0;

// src/auth.ts:41 `if (inFlight) return;`
export function check(who: Caller) {
  if (step[who] !== 0) return;
  sawBusy[who] = inFlight;
  step[who] = 1;
}

// src/auth.ts:43 `inFlight = true; await post(...)`
export function start(who: Caller) {
  if (step[who] !== 1) return;
  if (!sawBusy[who]) {
    inFlight = true;
    refreshes++;
  }
  step[who] = 2;
}

export const oneRefresh = () => refreshes <= 1;
```

The checker answers with `check("a")`, `check("b")`, `start("a")`, `start("b")`: both callers saw nothing in flight and both refresh. Checking `inFlight` again in the same step as the start makes it pass.

## Run

`npx tla specs/tla/<what>.tla.ts -noTE` (or the project's own `tla`). Exit 0 with "No error has been found" passes; exit 12 prints the order that breaks a rule. A parse error, a construct it does not take, a warning about a skipped export or a search that did not finish is not a pass. Reading the output: `LIB/reading-a-failure.md`.

## Fail first

- **A bug**: model the code as it is. The order the checker prints is the hypothesis: make a test bring the real code into that order and watch it fail. Fix the code, make the same change in the model, and both turn green.
- **New code**: take one guard out of the model, see the checker find the break, put it back.
- **A refactoring**: model the present behaviour before the first edit and keep the model green after every step; that is the proof that the behaviour survived. A break that appears only after your edit is yours. One that was there before is fixed in the same change, with its failing test.
- **Never** weaken a rule, narrow a type or add a constraint to get a pass. A constraint limits the search; say what it leaves out.

## Keep it

Where the project has `specs/tla/manifest.json`, enter the model there with the source files it stands for, so that a change to those files without the model is noticed.

## Report

The command, the states it explored, each rule with its result, the bounds, and what the model leaves out.
