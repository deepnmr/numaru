import { provenanceLine } from "./receipt-key.ts";

/**
 * The pre-commit check for commits that are made by hand. It lets the writer repair a mistake at once.
 * What a background job changed is checked in `screen.ts` before anything is merged.
 */
export const preCommit = `#!/bin/sh
# Written by numaru; restored by "/memfs repair".
bad=$(mktemp "\${TMPDIR:-/tmp}/numaru.XXXXXX") || exit 1
trap 'rm -f "$bad"' EXIT
# Git puts quotes around a name with a quote, a backslash or a control character, so every list below would be wrong.
git diff --cached --name-only | grep '^"' | while IFS= read -r path; do
  echo "  $path: memory file names cannot hold quotes, backslashes or control characters; rename it" >> "$bad"
done
git diff --cached --raw --no-renames --diff-filter=ACMT | while read -r _ mode _ _ _ path; do
  case "$mode" in
    100644|100755) ;;
    *) echo "  $path: a memory file must be a plain file, not a link or a submodule" >> "$bad" ;;
  esac
done
git diff --cached --no-renames --name-only --diff-filter=ACMT | grep -v '^"' | while IFS= read -r path; do
  if ! node -e 'const check = ${provenanceLine.toString().replaceAll("'", "'\\''")};
    const blob = require("node:child_process").execFileSync("git", ["cat-file", "blob", ":"+process.argv[1]], {encoding:"utf8",maxBuffer:16777216});
    process.exit(check(blob) === undefined ? 0 : 1)' -- "$path"; then
    echo "  $path: remove the reserved provenance header or save with the memory tool" >> "$bad"
  fi
  case "$path" in
    skills/*/*) ;;
    skills/*.md) echo "  $path: a skill is a folder, use skills/<name>/SKILL.md" >> "$bad" ;;
  esac
  case "$path" in
    *.md)
      if [ "$(git show ":$path" | sed -n '1p')" = "---" ]; then
        git show ":$path" | sed -n '2,/^---$/p' | sed -n 's/^\\([A-Za-z0-9_-]*\\):.*/\\1/p' | sort | uniq -d | while IFS= read -r key; do
          echo "  $path: the front matter has the key $key more than once; keep one" >> "$bad"
        done
      fi ;;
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
  grep -Eq '(AKIA[0-9A-Z]{16}|gh[pousr]_[A-Za-z0-9]{36}|sk-[A-Za-z0-9_-]{24}|[rs]k_(live|test)_[A-Za-z0-9]{16}|(gsk_|xai-|hf_)[A-Za-z0-9]{20}|xox[abprs]-[A-Za-z0-9-]{10}|PRIVATE KEY-----)' &&
  echo "  the change holds something that looks like a key; take it out" >> "$bad"
if [ -s "$bad" ]; then
  echo "Memory was not committed:"
  cat "$bad"
  exit 1
fi
exit 0
`;
