# Execution surfaces

How to run the engines on each surface, and when to move from one surface to another. `DIR` is the folder of the skill.

## The Python kernel (the default)

`DIR/scripts/kernel.py` is a Python process that keeps one namespace alive and reads cells from stdin. Start it as a background job, so it outlives each tool call:

| Situation | `bg_run` command |
|---|---|
| uv is installed | `uv run --with duckdb --with polars --with pyarrow --with numpy --with matplotlib python DIR/scripts/kernel.py` |
| no uv | `python3 DIR/scripts/kernel.py --site "$(node DIR/scripts/deps.mjs py)"` |
| a project venv that already has the packages | `.venv/bin/python DIR/scripts/kernel.py` |

uv builds the environment in its own cache; the first start downloads, later starts take a moment. `deps.mjs py [python]` installs polars and pyarrow, plus duckdb, numpy and matplotlib if that interpreter lacks them, into `~/.cache/numaru-data-scientist/py-cpXY` (or under `$NUMARU_DATA_CACHE`) with `uv pip install --target`, or `pip install --target` when uv is missing. It prints the folder; `--site` puts it first on `sys.path`. The interpreter itself is never changed: it is often the system's Python, and changing it breaks other programs. A second run installs nothing.

The kernel prints `%%ready python <version> <path>` when it is up. Then:

1. Send a cell with `bg_input`: the code, then a line that is exactly `%%`, each line ending in a newline.
2. Read with `bg_output` until `%%done <n> ok|error <seconds>s` appears. The output above it belongs to cell `n`.
3. On `error` the traceback names `<cell n>` and the line. The namespace survives the error; fix and send again.

```text
import duckdb, polars as pl
con = duckdb.connect()
con.sql("CREATE TABLE t AS SELECT * FROM 'data.csv'")
con.sql("SELECT count(*) FROM t").fetchone()
%%
```

- When a cell's last line is an expression, its value is printed, as in a notebook. Polars frames print as tables.
- The connection and every table live across cells: connect once per session, reuse.
- `duckdb.sql(...).pl()` hands a result to Polars through Arrow; `duckdb.register("name", frame)` goes the other way. Polars lazy plans run in the kernel across cells.
- `duckdb.sql("SELECT … FROM 'data.csv'")` queries files in place. Fetch plain Python values with `.fetchall()` or `.fetchone()` when no frame is needed.
- matplotlib runs without a display (`MPLBACKEND=Agg`). Save every figure as PNG and look at it with `read`; see `visualization.md`.
- Output arrives line by line, so a long cell can be watched while it runs. Do not send the next cell before the `%%done` of the previous one; the kernel would queue it, but the outputs then read as one.
- End it with `bg_kill` when the question is answered. Big tables hold memory until then.

## The JavaScript kernel

`DIR/scripts/kernel.mjs` does the same for JavaScript, under node or bun. Get DuckDB once per machine:

```bash
node DIR/scripts/deps.mjs js        # installs @duckdb/node-api into the cache; prints the file to import
```

Start `node DIR/scripts/kernel.mjs` with `bg_run` (it prints `%%ready node …`). A cell is the body of an async function: `await` works, `return x` prints `x`, and whatever must outlive the cell goes on `globalThis`.

```text
const { DuckDBInstance } = await import("<the printed path>");
globalThis.conn = await (await DuckDBInstance.create(":memory:")).connect();
const reader = await conn.runAndReadAll("SELECT category, SUM(v) AS total FROM 'data.csv' GROUP BY 1");
return reader.getRowObjects();
%%
```

- `COUNT` and `SUM` over integers come back as BigInt (`1945n`). Convert with `Number(x)` or `String(x)` before `JSON.stringify`, which throws on BigInt.
- Under bun, its built-in parsers cover formats without installing anything: `Bun.JSONL.parse`, `Bun.JSON5.parse`, `Bun.XML.parse`, `Bun.TOML.parse`, and `Bun.Archive` for tar files.
- nodejs-polars is not part of this skill: its API trails the Python release by major versions, and options that work in Python fail there with type errors from the native binding. Polars work belongs in the Python kernel.

## uv one-shots (isolation and fallback)

```bash
uv run --with duckdb --with numpy --with polars --with pyarrow python -c "<code>"
```

- Use them when no background job can run, or for a heavy, crash-prone step that should not run inside (and possibly kill) the kernel.
- List exactly the packages the code imports, plus pyarrow whenever `.pl()` is used.
- Each run pays for its start and imports (roughly 0.3 s when warm) and reads its inputs again: fine once, wasteful in a loop of questions.
- Beyond a few lines, write the code to a file in a scratch folder and `uv run --with … python file.py` instead of quoting it into `-c`.

## No session at all

The same engines, one process per batch of questions, through `bash`:

```bash
node -e '<the JavaScript kernel cell, as an async IIFE>'                                       # DuckDB through @duckdb/node-api
uv run --with duckdb python -c "import duckdb; print(duckdb.sql('SELECT …'))"                  # DuckDB through Python
python3 -c "import sys; sys.path.insert(0, '<deps folder>'); import duckdb; …"                # without uv
uv run DIR/scripts/quick-query.py data.csv "SELECT … FROM data"                              # no code at all
```

## When to change surface

Start in the Python kernel. Move only when a concrete need appears:

| Need | Move |
|---|---|
| polars or pyarrow missing in a kernel on a project venv | restart it with `--site "$(node DIR/scripts/deps.mjs py <that python>)"`, not a uv one-shot |
| a step that may crash or eat memory | a uv one-shot for that step only |
| no background jobs on this harness | the one-shot commands above |
| data remote or larger than memory | read `placement.md`: move the query, not the data |
