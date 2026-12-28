---
name: debugging
description: Investigate a failure by testing explicit hypotheses and tracing the responsible code before applying a fix.
---

# debugging

Use this procedure when its description matches the current task.
Keep the user's requested scope as the boundary of the work.

## Reproduce

Capture the smallest input that still produces the failure.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Trace the path

Follow the input through callers and the state that each one changes.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Test a hypothesis

Write one falsifiable explanation and the observation that would disprove it.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Fix the cause

Change the assumption responsible for the failure rather than hiding the output.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Protect the result

Add a regression test that fails without the change.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Finish

Review the acceptance conditions against the collected evidence.
Name any result that remains unverified and explain why.
Leave no implied completion claim for unfinished work.
Return the useful result in plain language.
