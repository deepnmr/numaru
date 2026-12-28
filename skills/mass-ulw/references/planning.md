# Planning a graph

Before `start`, write down in a few lines: the stages and which files connect them, how wide each stage is, why any node is not `quick`, and which node verifies. Then carry out that plan. When it has to change, say so and why.

## Cut the work

1. List the parts that can succeed or fail on their own: one to six. Every node belongs to exactly one of them.
2. Ask first how a part can become several small nodes, and only then which model it needs. Many small nodes side by side finish sooner, cost less, and one failure does not take the rest along. This holds when they write to different files, each prompt stands alone, and each result can be checked alone.
3. Leave a part whole when its pieces would write to the same files, when it is one judgement that needs the whole picture (a design, a root cause), or when explaining a piece takes longer than doing it.
4. Do not separate a change from its test. One node owns both.

Usual shapes:

- **Out and in**: independent nodes, then one that brings the results together. More than about ten results are first gathered by nodes that read a few files each.
- **Collect, doubt, write**: some nodes collect, others try to disprove what was collected, one writes.
- **Stage after stage**: when every node of the next stage needs the whole stage before, put one review node between them instead of drawing every line. A node that needs only one result depends only on that one.
- **Large harvests**: a node takes a batch (50 to 200 items) and writes one short report. Nodes are not items.

Fewer than three nodes in a wide stage usually means that it was not cut. Two nodes without a dependency are no graph but a `task` batch.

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
- At most 64 nodes in a run and 16 unfinished runs in a session (`graph.maxNodes`, `graph.maxRuns`). Nodes beyond the working places (`workers.perModel`, 5 for each model) wait their turn and stay `scheduled`: width costs time, not correctness.

## The node prompt

The prompt is all the helper has: no conversation, no reasons, nobody to ask. Write it so that a capable stranger does exactly what you mean. In this order:

1. **TASK:** one sentence that names the result.
2. **DELIVERABLE:** files, form of the report, proof.
3. **SCOPE:** what may be read and written, with paths; what is out of bounds, because a neighbour owns it.
4. **VERIFY:** the command the node runs on its own work, and the result that counts as good.
5. **STOP WHEN** the one condition that ends it.

Paste paths, facts and limits. "As discussed" means nothing to a stranger. Leave out what the node cannot act on. Make success something that is either true or false: exit status 0 and the file exists, not "works well". One role for one node: who writes does not review. `start` answers with advice when TASK or STOP WHEN is missing or when nothing verifies; heed it in the next graph, or cancel and start again under a new key.

## Verify

A graph that changes something ends with at least one node that depends on everything that was made. It runs the real check (test, build, request) and reports what came out. Documents with pages are checked as rendered pages, all of them. A node that builds on another checks first that what it needs is there.

## When something fails

- Read the error before you act. `error task_error` with a provider message is not the fault of your prompt: many nodes failing within seconds means the model is not reachable. Repair that, then `retry`.
- `retry` first, `amend` when the definition was wrong, `send` when the helper is still useful. A new key is a new run, never a second attempt.
- A failed node holds up only what depends on it. The others go on; skipping happens when nothing runs any more, so a `send` in time can still save the chain.
- A completed node may have said that it was blocked. Read the result, not the state.

## Research on a large scale

Read the ulw-research skill for the rules of evidence. Then: give each angle its own chain, collect, follow the leads, verify, with the files numbered per angle. Open wide, with sixty angles or more when the subject is broad, spread over several runs of at most half the node limit, so that `amend` has room for new leads. When a run settles, amend it with chains for the leads that are still open, until there are none. Each run ends in a node that condenses it; one last run reads only those summaries. Use a team only for the part that needs debate.
