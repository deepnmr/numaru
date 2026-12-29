# Ten kinds of slop, and what is not

Every kind has two halves. The second one is as binding as the first.

## 1. Comments that say nothing

Goes: a comment that repeats the line, a docstring that repeats the name, dividing lines, code that was commented out, a note without a task, a sentence about what was changed.
Stays: why something is done, limits and traps, links to tickets and standards, explanations of formulas and patterns, given/when/then in tests, marks for tools, licences.

## 2. Checks for what cannot happen

Goes: null checks for values whose type rules it out, `try` around code that does not fail, type tests of typed parameters, the same check in three layers, compatibility with a version that never existed, a `catch` that swallows everything or only prints.
Stays: checks where data comes from outside, errors of files, network and databases, fields that may be empty, a last `catch` at the top that records the error and ends properly. Also what guards an order: a lock, a mark for "already running", a check whether an answer is still wanted, a second look before a retry. From one caller it looks needless. It goes only when a test that lets the second event arrive between the two steps passes without it, and you can say what else keeps the order.
Instead: catch the error you expect and pass on the others. When two layers check, the one at the border stays.

## 3. Tangled code

Goes: more than three levels of nesting, nested ternaries, conditions with four or more parts, more than five parameters in a row, functions over 50 lines that do several things, lines that are clever instead of clear, long `if` chains over the variants of a type.
Stays: forms the project uses everywhere, hot paths that are written that way on purpose, plain conditions.
Instead: return early, give a condition a name, one parameter object, a `switch` or `match` that the compiler checks for completeness.

## 4. Needless layers

Goes: a function that only calls another, a helper with one caller that explains nothing, an interface with one implementation that no test replaces, a factory around a constructor, options nobody sets.
Stays: seams that tests or a second implementation use, borders that a framework asks for.

## 5. Wrong borders

Look for: a layer that reaches past its neighbour, business rules in a request handler, a module that reads the inside of another, a function with a harmless name and a side effect.
Repair it only when it was made by these changes and the repair is small. Otherwise report it. Exceptions the project has made for itself stay.

## 6. Dead code

Goes: unused imports, private functions and variables, branches that cannot be reached, old switches, debug output.
Stays: what is called through names in strings, reflection, configuration or a framework; public interfaces; a switch kept for the way back. Search the whole project for the name before you delete.

## 7. Duplicates

Goes: copied blocks with one different value, two helpers for the same thing, a number without a name in several places.
Stays: code that looks alike and changes for different reasons. Two similar places are no reason for a common layer.

## 8. Waste

Goes, only when the result is obviously the same: searching a list inside a loop where a set would do, computing the same value in every round, a copy nobody changes, one query per element where one for all exists.
Stays: everything whose order, errors or rounding could change; hot paths without a measurement.

## 9. Tests: missing, or good for nothing

Missing: a behaviour of these files that no test holds, in a project that keeps tests for such things. Add the narrowest one that fails when the behaviour changes. Not for the wording of texts.
Goes, each with its proof: what `references/junk-tests.md` in the folder of the `programming` skill lists, such as a test that cannot fail, one that pins the wording of a text, one that searches the source, one whose mock returns what is asserted, one that another test makes needless. If only the assertion is weak, repair it.
Stays: the only guard of anything, whatever its name; tests for a public interface, stored data, a security border, a platform or a reported bug; tests that were red before.

## 10. Files that are too large

A source file with more than 250 lines of code (without blank lines and comments) usually holds several subjects. Count them: `awk '!/^[[:space:]]*($|#|\/\/|\/?\*)/' <file> | wc -l`.

1. Name the subjects in it.
2. Propose files named after what they own. Never `utils`, `helpers`, `common` or `part2`.
3. Show the user the division before you make it; this is more than tidying.
4. Move without changing. The old place passes the names on where others import them.
5. Run tests and types again.

Stays: a file with one subject that is long by nature (a table, a grammar, a self-contained script), if one of its first ten lines says so with the reason (`// allow: SIZE_OK — <reason>`, in Python `# noqa: SIZE_OK  — <reason>`); generated files. If the project draws its line elsewhere, that line counts.
