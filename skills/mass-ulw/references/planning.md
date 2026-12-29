# Planning a graph

Write the plan down in a few lines before you call `start`: every node with the file it writes, why a category is higher than `quick`, and how the result will be proven. When a result changes the picture, plan again openly instead of correcting node after node.

## How large

- "Look into this" or "fix these" is a few nodes and a check of your own. "All of them", "thoroughly", an audit or research on a large scale is a wide graph with checking of its own. In doubt begin small: a finished run shows whether more is needed, and `amend` adds it without repeating what is done.
- List the parts of the request that can succeed or fail on their own. Each becomes a node. Do not make up parts that the request does not have.
- Several `quick` nodes side by side are better than one large node when they write to different files and each result can be checked alone.
- Leave a part whole when its pieces would write to the same files, when it is one judgement that needs the whole picture (a design, a root cause), or when explaining a piece takes longer than doing it.
- Do not separate a change from its test. One node owns both.
- Two nodes without a dependency are no graph but a `task` batch.

## Usual shapes

- **A chain for each item**: when the next step for an item needs only the result of that item, tie `read-1` to `fix-1` and `read-2` to `fix-2`. Every item moves on as soon as it can, and a slow one delays only itself.
- **A stage that waits for all**: only for work across the items, such as removing duplicates, comparing, or stopping because nothing was found. One node then gathers the stage, so that later nodes depend on it alone.
- **Out and in**: the last node reads the short reports of the others, never their raw output. More than about ten reports are first gathered by nodes that read a few each.
- **Large harvests**: a node takes a batch (50 to 200 items) and writes one short report. Nodes are not items.

## Choose a category

Use the categories of this installation (`default`, `quick`, `deep`, `plan`, `review`, `explore`, and what the settings add).

- Begin with `quick`: mechanical work, one file, a known pattern.
- `default` for a few files or a small judgement.
- `deep` for hard debugging or reasoning across modules, and for the one decision that everything else rests on.
- `review` for nodes that check others.

A higher category needs a reason of one line. A graph with only `deep` nodes was not planned. `subagent_type` instead of a category runs an agent definition; read-only agents such as `explore` cannot write files, so their results reach the next node only through you.

## Keep nodes apart

- Two nodes that may run at the same time never write to the same file. Otherwise tie them with `dependsOn` or make them one. Say in each prompt what it may read and write.
- Add a dependency only when the later node uses something the earlier one leaves. What you already know goes straight into the prompt.
- Before `start`: every dependency exists, there is no circle, every stage can begin.
- At most 64 nodes in a run and 16 unfinished runs in a session (`graph.maxNodes`, `graph.maxRuns`); nodes that `amend` adds count too. Nodes beyond the working places (`workers.perModel`, 5 for each model) wait their turn and stay `scheduled`: width costs time, not correctness.

## The node prompt

The prompt is all the helper has: no conversation, no reasons, nobody to ask. Write it so that a capable stranger does exactly what you mean. In this order:

1. **TASK:** one sentence that names the result.
2. **DELIVERABLE:** files, form of the report, proof.
3. **SCOPE:** what may be read and written, with paths; what is out of bounds, because a neighbour owns it.
4. **VERIFY:** the command the node runs on its own work, and the result that counts as good.
5. **STOP WHEN** the one condition that ends it.

Paste paths, facts and limits. "As discussed" means nothing to a stranger. Leave out what the node cannot act on. Make success something that is either true or false: exit status 0 and the file exists, not "works well". One role for one node: who writes does not review. `start` answers with advice when TASK or STOP WHEN is missing or when no node checks the others. The run goes on all the same: correct a real gap with `amend` once it has settled, and leave the rest.

## Verify

What a node reports is a claim. Prove the result before you report it, with the test, the build, the request or the file itself.

- One command: run it yourself. No node is needed for it.
- A node that checks is worth its cost when the check takes long, falls into parts that run side by side, or needs someone who has not seen the work. Its prompt names the exact command and what decides between PASS and FAIL.
- A node that builds on another checks first that what it needs is there.
- Documents with pages are checked as rendered pages, all of them.

When the user wants it thorough, or a wrong answer is expensive, choose from these:

- **Doubters**: a few nodes that try to disprove one claim, each without knowledge of the others, and call it disproved when they are not sure. Keep the claim when most of them fail.
- **Different eyes**: one node looks at correctness, one at safety, one tries to reproduce it.
- **Several drafts**: independent attempts at a hard design, compared by other nodes; the best one is finished.
- **Until nothing new comes**: when nobody knows how much there is to find, add searchers until two rounds in a row bring nothing that was not seen before.
- **What is missing**: one last node names what was not covered.

When you leave something out (only the first ten, a sample, no second try), say so in the report.

## When something fails

- Read the error before you act. `error task_error` with a provider message is not the fault of your prompt: many nodes failing within seconds means the model is not reachable. Repair that, then `retry`.
- `retry` first, `amend` when the definition was wrong, `send` when the helper is still useful. A new key is a new run, never a second attempt.
- A failed node holds up only what depends on it. The others go on; skipping happens when nothing runs any more, so a `send` in time can still save the chain.
- A completed node may have said that it was blocked. Read the result, not the state.

## Research on a large scale

Read the ulw-research skill for the rules of evidence. The graph part is this:

1. **Open with the angles the subject has**: sources, sub-questions, periods, competing approaches, neighbouring fields. One node for each. A broad subject has dozens, a narrow one a handful; angles added to fill a list bring waiting time and no coverage.
2. **Grow until it is dry.** When the run has settled, collect the leads its nodes left open, drop every lead that was seen before, also the rejected ones, and `amend` the run with one node for each new lead. Stop when a round brings nothing new. A run that ends after its first harvest is broad and shallow.
3. **Each node** writes a file of its own, numbered per angle, names the source of every claim, and lists apart what it only remembers.
4. **Verify in clusters.** One node for a group of related angles opens the sources again behind the claims the result will rest on, and searches for the opposite. A check for every single angle only when the user asked for claim by claim.
5. **Condense in two steps** when one helper cannot hold it all: runs of at most half the node limit, so that `amend` has room, each ending in a node that condenses its own files; one last run reads only those summaries. When everything fits, one such node is enough.

Use a team only for the part that needs debate.
