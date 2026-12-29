---
name: git
description: "Works with local git: atomic commits, push, worktrees, merge, rebase, squash, blame, bisect, recovery. Use for every commit or push and for when or why code changed. On GitHub itself: github."
---

# Git

Look before you act, change only what was asked, and be able to undo it.

This skill is about the repository on this computer. Pull requests, checks, issues and merging on GitHub belong to the `github` skill; give it the commit you pushed.

## Which job is it

- **Commit**: put local changes into commits.
- **Rewrite**: rebase, squash, fixup, split, reorder.
- **Share**: take over the base branch, push.
- **Search**: when, by whom or why something changed; which commit broke it.
- **Look**: branch, state, differences. Changes nothing.

Committing, rewriting, pushing, resetting, popping a stash and deleting need the user's request for exactly that. A question is answered, not turned into an operation.

## How to call it

- Name the repository in every call: `git -C <absolute path> ...`. A `cd` of an earlier call is gone.
- Join steps that need each other with `&&`, or begin with `set -e`. After a failed fetch or checkout a `;` runs the rest on the wrong commit. Reads that do not need each other go into one call.
- A commit from a message or another computer is not here until it is fetched: `git fetch origin <branch>`, then `git rev-parse --verify '<ref>^{commit}'`, before you check it out, compare or merge it.
- Never let two commands write to one working folder at the same time. An `index.lock` error usually means that; find the other command before you touch the lock.
- `--stat` or `--name-only` first, then the file that matters.

## First, the facts

Run what applies: `git status --short --branch`, `git diff --stat`, `git diff --staged --stat`, `git log --oneline -30`, `git stash list`, `git merge-base HEAD <base>`.

`git symbolic-ref --short refs/remotes/origin/HEAD` names the default branch. Do not guess `main` or `master`; when it answers nothing, use the branches that exist and say which. A repository without an upstream is normal. `git diff A..B` compares two ends, `git diff A...B` shows only what B did since they parted. A command that failed proves nothing.

## Commit

1. Read the last 30 subjects and take over their language, form and length. Do not bring in a convention the project does not use.
2. Read the whole difference, not the list of files. Changes that were there before your work or have nothing to do with the request stay out; name them in the report.
3. Form groups that can each be understood and reverted alone: one behaviour with its tests. Different modules, configuration, documentation and generated files are separate groups, unless the project would be broken in between. Generated files go with the source they come from.
4. Several groups are several commits. One commit is right for one indivisible change, or when the user wants one.
5. Stage by path. `git add -A`, `git add .` and `commit -a` are only for a worktree you made yourself, where every change is yours. For a part of a file, write the wanted hunks to a patch and use `git apply --cached`; `git add -p` waits for a keyboard.
6. Before each commit read `git diff --staged`: is everything in it that belongs together, nothing else, and no secret?
7. Commit, then look at `git log -1 --stat`. When a hook fails, repair the cause. Never pass it by with `--no-verify`.

The message says what is different now and, when it is not obvious, why. Author and committer are the user's own, as the repository is set up. If no name is set, say so and stop; do not make one up with `-c user.name=`.

## Worktrees

- One task, one worktree, one branch: read `git worktree list`, fetch, then `git worktree add -b <branch> <path> origin/<base>`. A branch that is checked out elsewhere cannot be checked out or moved here.
- **No `git stash` in a repository with several worktrees.** They share one stash, and a `pop` in the wrong one brings foreign changes into your folder. Park work as a commit on your own branch.
- Remove what you added when its work is merged or given up: `git worktree remove <path>`, then the branch.

## Rewrite

- Write down the present commit (`git rev-parse HEAD`) before you begin. It is the way back.
- Main, release and protected branches are not rewritten unless the user names the branch and the operation.
- Find out whether the commits were pushed. If so, others may have them: ask before a forced push, and use `--force-with-lease` with the expected commit, never `--force`.
- Changes that are not committed are secured first, on purpose and visibly. `reset --hard` and `clean` destroy them: run these only where you have just read the status.
- Without an editor: `git commit --fixup=<hash>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base>`. For another order or a squash, let `GIT_SEQUENCE_EDITOR` be a small script that writes the list.
- When it goes wrong: `git rebase --abort`. After it has finished: `git reset --hard <written-down commit>`, only with nothing uncommitted and after telling the user.
- Afterwards compare: `git diff <old> <new>` is empty when only the form of the history changed. Run the tests, and show the log from the base.

## Take over the base, push

- Follow the project's rule for merge or rebase. Without one: merge the base into a branch that is already pushed, rebase only what was never pushed.
- Look ahead: `git merge-tree --write-tree --name-only HEAD origin/<base>` touches nothing, names the files in conflict and then ends with 1 (git 2.38 or later).
- `git diff --name-only --diff-filter=U` lists the open conflicts. Solve each by what both sides wanted: read both and their commits; taking one side as a whole needs a reason. A lockfile or generated file is made again from the solved sources, never picked with `--ours` or `--theirs`.
- Push only when no merge or rebase is under way, no path is unmerged, and the checks passed on exactly this commit.
- After the push read what arrived: `git ls-remote origin refs/heads/<branch>`. That commit is what you give to the `github` skill, which waits for the checks. Do not wait with `sleep`.

## Search

| Question | Command |
|---|---|
| When did this text come or go? | `git log -S'<text>' -- <path>` |
| Which commits touched lines like this? | `git log -G'<pattern>' -- <path>` |
| Who changed these lines last, moves left out? | `git blame -w -C -L <from>,<to> <file>` |
| What happened to this function? | `git log -L :<name>:<file>` |
| The file before it was renamed? | `git log --follow -- <file>` |
| Which commit broke it? | `git bisect start <bad> <good>`, then `git bisect run <command>` |
| Where did my commit go? | `git reflog`, `git fsck --lost-found` |

- The last commit on a line is often only a reformatting. Go on before it until the line gets its meaning.
- `git bisect run` needs a command that fails for this fault only; exit status 125 skips a commit that cannot be tested. End with `git bisect reset`. With uncommitted work, search in a worktree of its own.
- An answer names the commit, its subject and the file with the line. The reason comes from the message or the difference; mark what is your own conclusion.

## Before you finish

- The branch is known, foreign changes are untouched, and nothing half-done is left (`git status` names a running rebase, merge or bisect).
- Report the commits with hash and subject, what is still uncommitted, what you checked, and how to undo a rewrite.
