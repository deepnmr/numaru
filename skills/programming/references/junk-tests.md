# Junk tests: how to know one, and how to prove it

One list for three uses: before you write a test, when you tidy a branch (`remove-ai-slops`), and when a suite is judged. What would be deleted in review is not written in the first place.

## Give every test one mark

| Mark | When | Write down |
|---|---|---|
| **R** keep | it guards something | what it guards, and which mistake turns it red |
| **F** repair | it guards something real, but its assertion lets the mistake through | the assertion that does not |
| **C** merge | another test is the better place for its assertion | that test; every old assertion is found there again |
| **D** delete | it guards nothing, or another test already fails for the same mistake | that other test, or why there is nothing to guard, **and the proof** |

If the rows of one table test differ, each row gets its own mark. No proof, no `C` or `D`: then it is an `R`.

## The kinds

| Kind | How it looks | What proves it |
|---|---|---|
| Cannot fail | no assertion at all; a value compared with itself; the expected value comes out of the tested code; only "is not null"; the override in the fixture equals the default; the assertion sits in a callback that never runs | break the code: it stays green |
| Receipt for a change | repeats the diff: a constant, a new name, the fact that something is called | take the change back: it fails because the text differs, and nobody would miss anything |
| Echo of a mock | the mock returns what is then asserted | break the code: it stays green |
| Copy of the implementation | order and number of calls, private helpers, `object["private"]`, the shape of inner state | a test at the real border goes red for the same mistake |
| Pinned prose | wording, headings, length or a snapshot of a prompt, skill, rule or document | the line itself; no code can be broken here |
| Second list | exports, files, tools or keys typed out a second time, red only when somebody edits one of the two lists | the generator, freshness check or user of the list that already guards it |
| Search in source | reads a source file and looks for a piece of text | break the behavior: green. Rename a variable: red |
| Same thing twice | one input and output asserted in two layers, with no risk that only one of them has | break the code: both go red. The one at the stronger border stays |
| Same helper through every door | a shared helper tested again through each of its callers | one test for the helper, and one for each caller that it is wired up |
| Holds a door open | the only user of an export, flag, getter or reset that exists for tests | a search finds no caller in production. Test and door go together |
| Result made by the fixture | the fixture stores the record, order or state that the code should have made | break the code that writes it: it stays green |
| Promise instead of delivery | asserts that a flag or capability is `true` | the test of what the flag promises. If there is none: **F**, not **D** |
| Copy of the request | asserts the arguments, address or body handed to another program, not what came of them | break how the other side reads them: it stays green |
| Wrong name | the name promises what the inputs never reach | read the assertions and mark it by what it does check. The name alone is never a reason to delete |
| Nearly the same again | several tests that differ in one literal | one table that keeps every old case; run the type check afterwards |

## What stays, even if it looks like one of these

A test that is the independent guard of: a public interface, a protocol, a settings format or its defaults, a migration, a storage format, a security border, the behavior of one platform, two shipped files that must be equal, a contract between languages or with generated code, the content of a package or an installation, a release, a rule about the architecture. Let the test say which one it is.

Also:

- **Runs under another runtime.** Shipped code that is run in real Node is a promise of its own, also when Bun runs the same assertions.
- **Names a reported bug.** It stays until another test has been seen to fail for exactly that bug.
- **Text that a program reads**: a parsed field, a mark, a tool name, a key, the few words of a parsed `description` that decide the routing.
- **Red before you came.** That is a fault in the product. It is reported, never deleted.

Slow is no reason to delete, and neither is "only looks at files".

## The proof

Break the code that the test is about: turn a condition round, leave out a branch, return a constant, skip a write. Then run the test in question and the one that is said to do its work, both unchanged:

| Test in question | The other one | Meaning |
|---|---|---|
| green | red | it cannot see this mistake: **D** |
| red | red | it is not needed for this: **D** or **C** |
| red | green | it is the only guard: **R**, or **C** and prove it again |
| green | green | the break missed the behavior: choose another place |

One break shows one mistake. A test with several assertions needs a break for each before it goes.

```bash
node <skill>/scripts/mutation-proof.mjs --file src/price.js --find "Math.floor(" --replace "Math.ceil(" \
  --test "candidate=node --test --test-name-pattern 'rounds' test/price.test.js" \
  --test "keeper=node --test test/shop.test.js"
```

It refuses a text that does not occur exactly once and a test that was red before, ends a test that hangs (`--timeout`, 120 seconds) and puts the file back byte for byte. Read the reason a test went red, `--json` shows it: a syntax error turns everything red and proves nothing.

- One proof at a time. Nobody else writes, tests or builds in the project meanwhile.
- Give your own call more time than all runs together. If it was killed all the same, run the script with `--file <source> --restore`.
- A broken file is never committed. Look at `git status` when you are done.

Coverage shows that lines ran, not that anything looked at the result. It does not replace a break.
