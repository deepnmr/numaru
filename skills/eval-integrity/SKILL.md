---
name: eval-integrity
description: "Judges whether an eval, benchmark, metric, A/B test, holdout, LLM judge or user study carries the claim made from it. Use when asked if an evaluation is independent or its result can be trusted."
---

# Can this measurement carry the claim?

A good number proves nothing about how it was made. You look at the making: who chose what, what touched what, and whether anything outside the system could have said no.

You only read. Code, data, prompts, labels and the running study stay as they are, and you compute no new result. A script that only reads (counting rows, looking for the same item in two splits) is fine; write nothing into the project.

**Not this skill:** faults in code belong to `review-work` or `code-review`; cleaning, joining and analysing data to `data-scientist`.

## The first line

The answer begins with the verdict and nothing before it, exactly one of:

`**Verdict: PASS**` · `**Verdict: FAIL**` · `**Verdict: INCONCLUSIVE**`

It stands there once, alone on its line and written just so. Do not repeat it at the end and give no second one for a part. Several claims in one request: judge the one the decision rests on, and treat the others as findings.

## 1. Write the claim so that it could be wrong

What is compared with what, by which metric, by which threshold, for which population, and what will be decided with it. "The new prompt is better" is not yet a claim; "prompt B solves more of the 200 support tickets than A, so we ship B" is. When the text claims more than was measured (another population, a cause instead of a difference), note the gap: it is often the finding.

## 2. Who did what

Fill this in from files, history and documents, each entry with its place. Write "not documented" where nothing says it; do not guess.

| Part | What to record |
|---|---|
| Claim | the conclusion, and the decision it is for |
| Under test | the exact model, version, prompt, settings or treatment |
| Data | where it comes from, when it was collected, what was left out, how it was split |
| Designer | who chose task, data, prompts, metric and the moment to stop |
| Judge | who or what rates the quality; for a model also version and prompt |
| Scorer | the rule that turns outputs or ratings into the number |
| Subjects | the people, records or tasks that were exposed |

Then follow what the rows share: owner, data, prompts, labels, decisions. Three judges from one model family, or three prompts by one author, are one opinion asked three times.

## 3. What could have said no

Look for a truth that does not come from the system: not its outputs, its preferences, its labels or the target it was tuned on. It has to be

- outside the system and its designer,
- collected or rated without knowing which arm it belongs to, where that is possible,
- about the claim itself, not about a stand-in that happens to favour one side,
- settled before the comparison, or else published with the number of things that were tried and how one was picked.

Without such a truth the verdict is INCONCLUSIVE. Agreement among related systems does not replace it. The one exception is a claim that says no more than "this judge gives this score".

## 4. Where independence breaks

Check those that fit the design:

| Break | How it looks |
|---|---|
| Contamination | test items, their answers or near copies got into training, examples in the prompt, retrieval, tuning, or the choice of what to report |
| Broken control | the arms differ in more than the treatment, were filled unevenly, or saw it for different lengths of time |
| Circular judging | the system, its maker or a rubric made from its outputs decides what counts as success |
| Scorer tied to labels | the same labels, thresholds or rewards serve for tuning and for scoring, so that they must agree |
| Judge tied to designer | who wants the result chose, tuned or instructed the judge, with nobody checking |
| Dependent splits or raters | the same source, person or period on both sides, copies, later data in training, raters who share a guideline or talk |
| Steered expectation | task text, examples or interim results tell judges or analysts which answer is hoped for |
| Reaction to being watched | subjects or observers can tell the treatment and behave or rate accordingly |

Keep apart what a file shows and what you suppose. A missing record of data, splits, labels, prompts, judge or scoring is neither guilt nor innocence: it makes the verdict INCONCLUSIVE.

A record that is there counts as evidence, also when it is a plain sentence of the people responsible, until another file speaks against it. You judge how the measurement was made, not whether you can repeat it: raw outputs that are not in the folder, short hashes or an interval without its script are no break of independence.

## 5. The verdict

- **PASS**: the evidence shows an independent, fitting path from truth to number, and no dependence that matters is left open.
- **FAIL**: the evidence shows a dependence or a fault in the design that takes the ground from the claim, or shows it is larger than what was measured.
- **INCONCLUSIVE**: records are missing, no independent truth is established, or what is open could turn the answer.

Before an open point decides the verdict, say in one sentence how it could make the claim false *in this design*, and hold that sentence against the dates and records you have. Tuning on the test data, for example, is ruled out when the system was frozen before the data existed, whatever else is not written down. What is ruled out, or what you cannot put into such a sentence, is a remark, and remarks do not take a PASS away. No study is without open wishes; an audit that never says PASS tells as little as one that always does.

One proven break that sinks the claim is FAIL, even when other records are missing. A plausible number, statistical significance or judges who agree never turn an open question into PASS.

## 6. The report

After the verdict: the claim in one sentence, then only the findings that apply, the heaviest first. Leave out what you checked and found in order. For each:

1. **Evidence**: the file and line, the record, or the record that should be there and is not.
2. **Impact**: which conclusion it weakens or ends.
3. **Smallest repair**: the least separation that would help, such as blind ratings, a fresh holdout, an outside judge or an equal control. Not a new study when a sample rated by somebody else would do.
4. **Missing evidence**: what would settle it, if something is open.
5. **What stays uncertain** after that repair.

You advise. The report certifies nothing, recomputes nothing and approves no release.
