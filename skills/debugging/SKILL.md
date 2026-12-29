---
name: debugging
description: Investigate a failure by testing explicit hypotheses and tracing the responsible code before applying a fix.
---

# debugging

Use this procedure when its description matches the current task.
Keep the user's requested scope as the boundary of the work.
Every claim about the cause rests on a value observed at runtime, not on a story read out of the code.

## Runtime first

The procedure below is the same for every language; launching, attaching, stopping and asking are not. Before the first debugger, inspector or tracer command, read the reference for the runtime in this session, even for a language you know: each one has a trap that fails without a message.

| Runtime | Read before attaching |
|---|---|
| Python: CPython, pytest, asyncio, Django, FastAPI | `references/runtimes/python.md` |
| Node.js, tsx, ts-node, Bun, Deno, Vitest | `references/runtimes/node.md` |
| Rust: cargo, tokio, panics, unsafe | `references/runtimes/rust.md` |
| Go: goroutines, dlv, pprof, races | `references/runtimes/go.md` |
| Native code without trustworthy source: stripped C or C++, closed libraries, firmware | `references/runtimes/native-binary.md` |
| An application bundled into an executable: Bun, Node SEA, Deno compile, pkg, nexe, Electron, Tauri, PyInstaller | `references/runtimes/bundled-js-binary.md` |

Native or bundled? `file` calls both ELF or Mach-O. Run `node <this skill>/scripts/bytes.mjs identify <binary>`: it reads the raw bytes for each bundler's markers and names the reference to open. A size of 50 MB or more for a small program is another hint of a bundle.

Run debuggers that read lines (pdb, `node inspect`, dlv, gdb, lldb) as a `bg_run` job: send commands with `bg_input`, read with `bg_output`. Where a debugger speaks the Debug Adapter Protocol, drive it with `scripts/dap.mjs` (`references/dap.md`: commands, the `STOP:` lines to watch, adapters); for the DevTools protocol use a client of it. Either beats scraping a prompt.

Keep `.debug-journal.md` in the working folder. Write each breakpoint, debug line, environment variable, listening port, process and scratch file into it before you create it, and undo every entry before you finish. Each runtime reference ends with its own cleanup list.

In every step: keep observed facts apart from assumptions, tie each claim to its evidence in short notes, and leave the step only when its outcome can be checked.

## Reproduce

Capture the smallest input that still produces the failure.

## Trace the path

Follow the input through callers and the state that each one changes.

## Test a hypothesis

Write one falsifiable explanation and the observation that would disprove it. A round is one such explanation tested at runtime; it fails when the observation rules it out and leaves no other explanation standing.

Two rounds in a row failed: stop guessing. Ask three read-only reviewers at once, each from another angle (the cause too plain to notice, a boundary outside the code you read, an assumption that may be false), then build the next hypotheses from where they agree and from runtime checks that settle where they differ. How, and what to write down: `references/stuck.md`. Two more failed rounds after that: stop, and give the user the whole trace instead of a guessed fix.

## Fix the cause

Change the assumption responsible for the failure rather than hiding the output.

## Protect the result

Add a regression test that fails without the change, for the reason you found. See it: take the repair back for one run, or let `<programming>/scripts/mutation-proof.mjs` do so and put it back (`<programming>` is the folder of that skill, beside the folder of this file).
If the failure came and went with timing, let the test bring the events into the bad order itself. Do not wait and hope. When the order is not known yet (only under load, now and then, when a cancel, retry or reconnect overlaps), model the steps with TLA-ts as `<programming>/references/tla.md` says: it prints the order that breaks, which is the hypothesis and the order for the test.

## Finish

Review the acceptance conditions against the collected evidence.
Walk the journal: every entry undone, `git diff` shows only the fix and its test, the journal itself removed.
Name any result that remains unverified and explain why.
Leave no implied completion claim for unfinished work.
Return the useful result in plain language.
