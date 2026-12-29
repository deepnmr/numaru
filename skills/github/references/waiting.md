# Waiting for checks and runs

`DIR` is the folder of the skill.

## A short wait, up to about four minutes

Run it in `bash` and go on with its answer:

```sh
node DIR/scripts/github.mjs pr wait 42 --repo o/n --head <sha> --timeout 4
```

The same holds for every wait in a session without a screen that ends with its answer (`nmr -p`): there nothing wakes you later, so wait in `bash` with the time you need.

## A long wait

Start it with the `monitor` tool and do other work. The answer goes into a file, and one line wakes you, also when the wait ends with an error:

```json
{"op": "command", "title": "checks of 42", "pattern": "^CI_SETTLED",
 "command": "node DIR/scripts/github.mjs pr wait 42 --repo o/n --head <sha> > /tmp/pr-42-<sha>.json 2>&1; echo CI_SETTLED $?"}
```

Write the real path for `DIR` and a file name of its own for each wait. `CI_SETTLED 0` means passed, `8` not finished in time, `1` everything else: read the file. If there is nothing else to do, end your turn; do not ask again and again.

`bg_run` works too when the login comes from `gh`. It does not hand `GH_TOKEN` or `GITHUB_TOKEN` on to the command, the monitor does.

## What decides the result

- **`--head`**: give the commit you verified or have just pushed (`git rev-parse HEAD`). A new push shows after some seconds, so another commit counts as "still starting" for `--grace` seconds (120). After that the answer is `head_moved`, not green checks for a commit you never saw.
- Within the same time a pass needs the same set of checks twice in a row, because checks register one after another. Checks that the base branch demands and that have not reported count as pending; `requiredChecks: null` means that this login may not read those rules.
- The first failure ends the wait. `--all` lets the others finish first.
- `--interval` is 30 seconds, at least 10. `--timeout` is 60 minutes. One wait for each pull request is enough.
- A short fault of the network or of GitHub does not end the wait; `missedPolls` counts them.
- `run wait <id>` waits for one run. After `run rerun` pass `--attempt <nextAttempt>`, or you read the old result.

## After the verdict

| verdict | Next |
|---|---|
| `pass` | Report it. If the user asked for the merge: `pr merge 42 --match-head <headSha of the answer>` |
| `fail` | `run logs <runId of failing> --grep '##\[error\]'`, then correct the cause and wait for the new commit |
| `head_moved` | Somebody pushed. Read `pr view` and verify the new commit |
| `no_checks` | Nothing was tested, so this is no pass. `run list --sha <sha>` shows whether a workflow began; a conflict with the base also keeps workflows from starting |
| `timeout` | Look at `pending` and at `run view`. Same commit: wait again. Do not start CI again |
