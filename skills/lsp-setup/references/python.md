# Python

| | |
|---|---|
| Entry in `codetools.servers` | `python` (numaru has it by default) |
| Program | numaru's entry: `pyright-langserver --stdio`; recommended: `basedpyright-langserver --stdio` |
| numaru's endings | `.py` |
| Endings worth adding | `.pyi` |

## Install

The recommended server is basedpyright, a stricter fork of pyright. Inside the project, the same on macOS, Linux and Windows:

```bash
npm install -D basedpyright
```

numaru takes `node_modules/.bin/basedpyright-langserver` once the folder is trusted. `npm install -D pyright` does the same for numaru's default program. Python-based installs also work, on every system: `pip install basedpyright`, or `uv tool install basedpyright` on macOS and Linux (uv keeps it apart from the project venvs and puts it in `~/.local/bin`). `uv tool`, a global pip and `npm -g` change the user's machine: run them only when the user agrees. A pip install into the project venv ends up in `.venv/bin`, which numaru only sees if that folder was on PATH when numaru started.

```bash
command -v basedpyright-langserver || ls node_modules/.bin/basedpyright-langserver
```

## Settings

With pyright installed, nothing is needed for `.py`. To use basedpyright and cover stub files too, the user puts the whole entry into `~/.numaru/agent/layer-data/numaru/settings.json` (it replaces numaru's `python` entry):

```json
{ "codetools": { "servers": {
  "python": { "command": "basedpyright-langserver", "args": ["--stdio"], "extensions": [".py", ".pyi"] }
} } }
```

numaru sends no initialization options and gives the server its defaults for every setting it asks for. Settings live in the project instead: `pyrightconfig.json`, or `[tool.basedpyright]` / `[tool.pyright]` in `pyproject.toml`. The type-check mode, `venvPath` and `venv` go there.

## Other servers

| Program | Role | Install |
|---|---|---|
| `basedpyright-langserver --stdio` | strictest type checks, recommended | `npm install -D basedpyright` / `pip install basedpyright` |
| `pyright-langserver --stdio` | Microsoft's type checker, numaru's default | `npm install -D pyright` / `pip install pyright` |
| `ty server` | Astral's type checker, very fast, still before 1.0 | `pip install ty` / `uv tool install ty` |
| `ruff server` | lint and format only, no types | `pip install ruff` / `uv tool install ruff` |

Order of choice: basedpyright, then pyright, then ty. To use ty, give the `python` entry `"command": "ty", "args": ["server"]`.

ruff is meant to run next to a type server, not in its place. numaru cannot do that: it starts one server per ending, the first entry that lists it. Keep a type server on `.py` and run ruff as a command instead, for example `ruff check path/to/file.py` and `ruff format --check .`.

## Problems

- Not found: the program sits in `node_modules/.bin` of a folder that is not trusted yet, or in a folder (`~/.local/bin`, `.venv/bin`) that was not on PATH when numaru started. Restart numaru with it on PATH, or give an absolute path as `command`.
- Imports are reported as missing: the server does not see the project venv. Set `venvPath` and `venv` in `pyrightconfig.json` (or `pyproject.toml`). Starting numaru from a shell with the venv active also helps, since the venv's `bin` is then first on PATH.
- `.pyi` files get no diagnostics: the entry does not list `.pyi`.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.py
```

Then `code_diagnostics` on the same file in the session.
