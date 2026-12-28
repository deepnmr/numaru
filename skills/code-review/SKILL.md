---
name: code-review
description: Review a diff for concrete defects, test gaps, and compatibility risks, with actionable file references.
---

# code-review

Use this procedure when its description matches the current task.
Keep the user's requested scope as the boundary of the work.

## Understand intent

Read the requested change and identify its acceptance conditions.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Read the diff

Read the entire changed function together with its callers.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Trace behavior

Trace important inputs through validation and state changes.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Check coverage

Check whether regression tests would fail for the defects under consideration.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Write findings

Report actionable defects by severity with file and line references.
Separate observed facts from assumptions.
Keep notes concise and connect each claim to its evidence.
Stop this step when its stated outcome can be checked.

## Finish

Review the acceptance conditions against the collected evidence.
Name any result that remains unverified and explain why.
Leave no implied completion claim for unfinished work.
Return the useful result in plain language.
