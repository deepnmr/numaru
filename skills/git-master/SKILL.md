---
name: git-master
description: "Works on git history: atomic commits, rebase, squash, blame, bisect, recovery. Use for every commit and every question about when or why code changed; not for plain edits."
---

# Git

Look before you act, change only what was asked, and be able to undo it.

## Which job is it

- **Commit**: put local changes into commits.
- **Rewrite**: rebase, squash, fixup, split, reorder.
- **Search**: when, by whom or why something changed; which commit broke it.
- **Look**: branch, state, differences. Changes nothing.

Committing, rewriting, pushing, resetting, popping a stash and deleting need the user's request for exactly that. A question is answered, not turned into an operation.

## First, the facts

Run what applies, side by side: `git status --short --branch`, `git diff --stat`, `git diff --staged --stat`, `git log --oneline -30`, `git stash list`, `git merge-base HEAD <main branch>`. A repository without an upstream or without `main` is normal: use the branch it has and say which. A command that failed proves nothing.

## Commit

1. Read the last 30 subjects and take over their language, form and length. Do not bring in a convention the project does not use.
2. Read the whole difference, not the list of files. Changes that were there before your work or have nothing to do with the request stay out; name them in the report.
3. Form groups that can each be understood and reverted alone: one behaviour with its tests. Different modules, configuration, documentation and generated files are separate groups, unless the project would be broken in between. Generated files go with the source they come from.
4. Several groups are several commits. One commit is right for one indivisible change, or when the user wants one.
5. Stage by path. For a part of a file, write the wanted hunks to a patch and use `git apply --cached`; `git add -p` waits for a keyboard.
6. Before each commit read `git diff --staged`: is everything in it that belongs together, nothing else, and no secret?
7. Commit, then look at `git log -1 --stat`. When a hook fails, repair the cause. Never pass it by with `--no-verify`.

The message says what is different now and, when it is not obvious, why. Author and committer are the user's own.

## Rewrite

- Write down the present commit (`git rev-parse HEAD`) before you begin. It is the way back.
- Main, release and protected branches are not rewritten unless the user names the branch and the operation.
- Find out whether the commits were pushed. If so, others may have them: ask before a forced push, and use `--force-with-lease` with the expected commit, never `--force`.
- Changes that are not committed are secured first, on purpose and visibly. Do not pop a stash onto a conflict.
- Without an editor: `git commit --fixup=<hash>`, then `GIT_SEQUENCE_EDITOR=: git rebase -i --autosquash <base>`. For another order or a squash, let `GIT_SEQUENCE_EDITOR` be a small script that writes the list.
- A conflict is solved by what both sides wanted. Read both and their commits; taking one side as a whole needs a reason.
- When it goes wrong: `git rebase --abort`. After it has finished: `git reset --hard <written-down commit>`, only with nothing uncommitted and after telling the user.
- Afterwards compare: `git diff <old> <new>` is empty when only the form of the history changed. Run the tests, and show the log from the base.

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

## Pictures for a pull request

Upload them as attachments on the web page of the pull request. Do not commit them, do not make a release for them, and do not use other image hosts.

## Before you finish

- The branch is known, foreign changes are untouched, and nothing half-done is left (`git status` names a running rebase, merge or bisect).
- Report the commits with hash and subject, what is still uncommitted, what you checked, and how to undo a rewrite.
