# Strict pyproject.toml (uv + basedpyright + ruff)

A strict but workable baseline for current Python projects. Paste it, then add your own
dependencies.

## Start a project

```bash
# Publishable library (PyPI)
uv init --lib ledgerkit
cd ledgerkit

# Or an application
uv init --app billing
cd billing

# Developer tools
uv add --dev basedpyright ruff pytest
```

`uv init` writes `pyproject.toml`, `.python-version` and a `src/` layout. Swap the `[tool.*]`
tables in its `pyproject.toml` for the ones below.

## Complete file

```toml
[project]
dependencies = []
description = "..."
name = "billing"
readme = "README.md"
requires-python = ">=3.13"
version = "0.1.0"

[dependency-groups]
dev = [
    "basedpyright>=1.21",
    "pytest>=8",
    "pytest-cov>=5",
    "ruff>=0.8",
]

# === basedpyright ===================================================
# Mode "all" turns every report into an error.
# Docs: https://docs.basedpyright.com/latest/configuration/config-files/
[tool.basedpyright]
exclude = ["**/.venv", "**/__pycache__", "**/dist", "**/build"]
include = ["src", "tests"]
pythonPlatform = "All"         # already the basedpyright default; stated on purpose
pythonVersion = "3.13"
typeCheckingMode = "all"

# Mostly errors under "all" already; spelled out so the intent is visible.
reportMissingParameterType = "error"          # parameters need types
reportMissingReturnType = "error"             # functions need a return type
reportPrivateUsage = "error"                  # honour the _private convention
reportUnnecessaryTypeIgnoreComment = "error"  # stale ignores get removed
reportUnusedCallResult = "warning"            # dropped return values show up
reportUnusedVariable = "error"                # unused names fail

# For gradual adoption only:
# baselineFile = "./.basedpyright/baseline.json"

# === ruff ===========================================================
# select = ["ALL"] enables everything; the ignore list below is the
# short set that fights the formatter or adds no value.
# Docs: https://docs.astral.sh/ruff/linter/#rule-selection
[tool.ruff]
line-length = 88               # ruff default; 100 or 120 are acceptable too
src = ["src", "tests"]
target-version = "py313"

[tool.ruff.format]
docstring-code-format = true
docstring-code-line-length = "dynamic"
indent-style = "space"
quote-style = "double"

[tool.ruff.lint]
fixable = ["ALL"]
select = ["ALL"]
unfixable = []
ignore = [
    "COM812",   # trailing comma: clashes with the formatter
    "CPY001",   # no copyright header per file
    "D203",     # we keep D211 instead
    "D213",     # we keep D212 instead
    "FBT001",   # boolean positional parameter
    "FBT002",   # boolean positional default
    "FIX002",   # TODO lines are allowed
    "ISC001",   # implicit concat: clashes with the formatter
    "TD002",    # TODO without author
    "TD003",    # TODO without issue link
]

[tool.ruff.lint.flake8-bugbear]
# typer and fastapi put calls in defaults to attach parameter metadata.
# Without this list B008 fires on every typer command and fastapi route.
extend-immutable-calls = [
    "fastapi.Body",
    "fastapi.Cookie",
    "fastapi.Depends",
    "fastapi.File",
    "fastapi.Form",
    "fastapi.Header",
    "fastapi.Path",
    "fastapi.Query",
    "typer.Argument",
    "typer.Option",
]

[tool.ruff.lint.per-file-ignores]
"scripts/**/*.py" = [
    "INP001",   # no __init__.py needed in scripts/
    "T201",     # print is fine in scripts
]
"tests/**/*.py" = [
    "ARG",      # fixtures look like unused arguments
    "D",        # tests need no docstrings
    "PLR2004",  # literal numbers are test data
    "S101",     # pytest is assert
    "SLF001",   # tests may reach private members
]

[tool.ruff.lint.pydocstyle]
convention = "google"  # "numpy" or "pep257" also work

# === pytest =========================================================
[tool.pytest.ini_options]
addopts = ["-ra", "--strict-markers", "--strict-config"]
filterwarnings = ["error"]
minversion = "8.0"
testpaths = ["tests"]

# === coverage =======================================================
[tool.coverage.run]
branch = true
source = ["src"]

[tool.coverage.report]
exclude_lines = [
    "@(abc\\.)?abstractmethod",
    "if TYPE_CHECKING:",
    "if typing.TYPE_CHECKING:",
    "pragma: no cover",
    "raise NotImplementedError",
]
```

## Reasoning

### basedpyright in `"all"` mode

Modes from strictest to loosest:

| Mode | Effect |
|---|---|
| `"all"` | every diagnostic is an `error` |
| `"recommended"` | same rules, milder ones as `warning`; with `failOnWarnings = true` CI still fails |
| `"strict"` | the strict mode of pyright |
| `"standard"` | the default |
| `"basic"` / `"off"` | loose, or nothing |

`"all"` also switches on checks only basedpyright has: `reportImplicitOverride`,
`reportImplicitStringConcatenation`, `reportIncompatibleUnannotatedOverride` and
`reportUnannotatedClassAttribute`. There is nothing extra to opt into.

`pythonPlatform = "All"` is the basedpyright default, which beats pyright's choice of the host
OS: imports that only exist on one platform are reported as errors.

### ruff with `select = ["ALL"]`

The ruff docs warn to use ALL with care, because each upgrade quietly turns on new rules. For a
strict setup that is the point: a new rule is an error until someone argues for ignoring it.

Why each ignore is there:

| Rule | Reason |
|---|---|
| `COM812`, `ISC001` | they conflict with `ruff format`, as ruff's own docs state |
| `D203` vs `D211`, `D213` vs `D212` | the pairs exclude each other; keep the modern half |
| `CPY001` | few projects want a copyright header in every file |
| `FBT001`, `FBT002` | boolean flags are natural in typer CLIs; banning them makes typer clumsy |
| `TD002`, `TD003`, `FIX002` | TODOs without a JIRA link are acceptable in solo or internal code |

ruff 0.8.0 (November 2024) **removed** `ANN101` and `ANN102`. Do **not** list them in `ignore`:
ruff rejects unknown rule codes.

The `tests/**` per-file-ignores follow common practice in public repositories such as
`community-of-python/auto-typing-final` and `Preston-Landers/concurrent-log-handler`.

## CI gate

```bash
# Any finding fails the build.
uv run ruff format --check
uv run ruff check
uv run basedpyright
uv run pytest
```

Wrapping all four in one `make ci` target is fine.

## What enforces what

Together with `scripts/check-python.py`, this config covers:

| Guarantee | Mechanism |
|---|---|
| Exhaustive match | basedpyright `all` + `assert_never` |
| No `Any` | basedpyright `all` + checker rule `cast-any` |
| Ignored return values | `reportUnusedCallResult = "warning"` |
| Immutable by default | checker rules `mutable-dataclass` and `missing-slots` |
| No surprise `None` | strict `None` analysis in basedpyright |
| Constants stay constant | basedpyright flags reassignment of `Final` |
| Unused variables | `reportUnusedVariable = "error"` |

## References

- basedpyright diagnostic settings: <https://docs.basedpyright.com/latest/configuration/config-files/#type-check-diagnostics-settings>
- `"all"` compared to `"recommended"`: <https://docs.basedpyright.com/latest/configuration/config-files/#recommended-and-all>
- basedpyright defaults: <https://docs.basedpyright.com/latest/benefits-over-pyright/better-defaults/>
- ruff rule selection: <https://docs.astral.sh/ruff/linter/#rule-selection>
- removal of ANN101/ANN102: <https://github.com/astral-sh/ruff/pull/14384>
- an ALL config in the wild: <https://github.com/community-of-python/auto-typing-final/blob/main/pyproject.toml>
- PEP 735 dependency groups: <https://peps.python.org/pep-0735/>
