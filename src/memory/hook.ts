/**
 * The pre-commit check for commits that are made by hand or by a background job in a worktree. It lets the writer
 * repair a mistake at once; the full check of a job's work happens in `run.ts` before anything is merged.
 */
export const preCommit = `#!/bin/sh
# Written by numaru; restored by "/memfs repair".
# mktemp alone ignores TMPDIR on macOS, and only that folder is open to a sandboxed job.
bad=$(mktemp "\${TMPDIR:-/tmp}/numaru.XXXXXX") || exit 1
trap 'rm -f "$bad"' EXIT
git diff --cached --name-only --diff-filter=ACMR | while IFS= read -r path; do
  case "$path" in
    skills/*/*) ;;
    skills/*.md) echo "  $path: a skill is a folder, use skills/<name>/SKILL.md" >> "$bad" ;;
  esac
  case "$path" in
    system/*.md|reference/*.md|people/*.md|skills/*/SKILL.md) ;;
    *) continue ;;
  esac
  if git show "HEAD:$path" 2>/dev/null | sed -n '2,/^---$/p' | grep -q '^read_only: *true'; then
    echo "  $path: is read_only" >> "$bad"
  fi
  head=$(git show ":$path" | sed -n '1p')
  body=$(git show ":$path" | sed -n '2,/^---$/p')
  if [ "$head" != "---" ] || ! printf '%s\\n' "$body" | grep -q '^---$'; then
    echo "  $path: needs front matter between two --- lines" >> "$bad"
    continue
  fi
  printf '%s\\n' "$body" | grep -Eq '^description: *[^ >|]' || echo "  $path: needs a one-line description" >> "$bad"
  if printf '%s\\n' "$body" | grep -v '^---$' | grep -Eq '^[A-Za-z0-9_-]+: *[^"'"'"'[ ].*(: | #|:$)'; then
    echo "  $path: put quotes around a value that holds ': ' or ' #'" >> "$bad"
  fi
done
git diff --cached --diff-filter=ACMR -U0 | grep '^+' |
  grep -Eq '(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|sk-[A-Za-z0-9_-]{24}|xox[abprs]-[A-Za-z0-9-]{10}|PRIVATE KEY-----)' &&
  echo "  the change holds something that looks like a key; take it out" >> "$bad"
if [ -s "$bad" ]; then
  echo "Memory was not committed:"
  cat "$bad"
  exit 1
fi
exit 0
`;
