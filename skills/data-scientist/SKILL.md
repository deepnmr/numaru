---
name: data-scientist
description: "Answers questions about data files with DuckDB and Polars in a Python session that stays alive. Use for CSV, Parquet or JSON analysis, joins, group-bys, time series, distributions, cleaning or charts."
---

# Data, with the cheapest engine that proves the answer

Choose where the computation lives before touching the data, then answer through the engine and surface that settle the question fastest.

`DIR` below is the folder of this file. Scripts print their result on stdout and their progress on stderr.

## 1. A session that stays alive

Each new process pays for its start, its imports and a fresh scan of the input, about a second or more. A session that stays alive pays once; after the first load a repeated query takes milliseconds. Exploring data is repeated querying, so this difference decides the session. Read `references/execution-surfaces.md` before the first query.

| Surface | Start | Use for |
|---|---|---|
| Python kernel, the default | `bg_run`: `uv run --with duckdb --with polars --with pyarrow --with numpy --with matplotlib python DIR/scripts/kernel.py`, or without uv `python3 DIR/scripts/kernel.py --site "$(node DIR/scripts/deps.mjs py)"` | everything: DuckDB, Polars, numpy, matplotlib in one living namespace |
| JavaScript kernel | `bg_run`: `node DIR/scripts/kernel.mjs` (or `bun`), DuckDB from `node DIR/scripts/deps.mjs js` | SQL work when the rest of the task is JavaScript |
| uv one-shot | `uv run --with duckdb … python script.py` | a heavy or crash-prone step that must not take the kernel down |
| No background jobs | the same commands through `bash`, several questions per process | |

Send a cell with `bg_input`: the code, then a line `%%`. Read with `bg_output` until the line `%%done <n> ok|error <seconds>s` appears; everything before it is that cell's output. Names, tables and connections live until `bg_kill`. Stop the kernel when the work is done.

`deps.mjs` installs into a cache folder of its own (`~/.cache/numaru-data-scientist`, or `$NUMARU_DATA_CACHE`) and never touches the interpreter, the project or a global prefix. If uv is missing, `node DIR/scripts/uv.mjs` says so and names the install command; installing uv is the user's decision (`references/uv-setup.md`).

## 2. Which engine

- **DuckDB** for work shaped like SQL: files queried in place, joins, aggregation, subqueries, window functions. It reads CSV, Parquet and JSON without loading them, spills to disk beyond its memory limit, and reads remote files with the same syntax.
- **Polars** for work shaped like a DataFrame: chains of expressions, reshaping, streaming beyond RAM. Read `references/polars-lane.md`; today's API differs from the one most examples remember.
- **numpy** when the numbers go beyond aggregation: statistical tests, linear algebra, FFT, sampling.
- **matplotlib** for charts in a file, a document or the kernel. A chart shown beside a reply is drawn in HTML by the `visualize` skill, which follows the reader's theme and width; compute the figures here and hand them over. Either way read `references/visualization.md` first.

Claims that one engine is N times faster depend on data shape, cardinality and hardware. When the choice really matters, measure on the data at hand.

## 3. Where the computation lives

Probe first: `node DIR/scripts/probe.mjs <files>` gives sizes, free memory, free disk, cores and a placement for each file; when the row count is unclear, count with a direct scan in the kernel (`duckdb.sql("SELECT count(*) FROM 'data.csv'")`). Details and recipes: `references/placement.md`.

- **In memory** when the working set stays within about a quarter of free memory *and* more than one query will follow: load once (`CREATE TABLE t AS SELECT …`, or a collected DataFrame), then iterate. One scan up front turns every later query from a rescan into milliseconds.
- **In place or streaming** for a single pass, or when the data exceeds memory: query the file directly (`FROM 'data.csv'`); beyond memory cap DuckDB and let it spill, or use Polars' streaming engine. **Never** load a dataset larger than memory: swapping stalls the whole machine, streaming only takes longer.
- **Remote, in place** when the data lives elsewhere: DuckDB reads Parquet and CSV over https and S3 and fetches only the columns and row groups the query needs. Data in a database: let its own SQL do the aggregation and fetch the result rows, never a dump of the table. Data on a machine you can run commands on: send the query there and bring back the small result. Rule: result much smaller than data, move the query; many local iterations planned, move a pruned copy once.

## Hard rules

- **No pandas.** DuckDB and Polars beat it on every workload here, and the environments this skill sets up do not contain it. `.df()` on a DuckDB result fails without pandas; use `.pl()` (through Arrow) instead.
- Excel is not read directly: export it to CSV or Parquet first.

## Answer

Answer the question. For anything heavy give the row counts and the time. Then stop: no extra charts, no exploration beyond what the question needed. Draw a chart when asked, or when the answer is a shape that prose cannot carry (a trend, a distribution, a comparison), and then follow `references/visualization.md` including its look at the picture.

## Without any session

`uv run DIR/scripts/quick-query.py <file> "SELECT … FROM data …"` answers one question without code; `--filter "<Polars SQL expression>"` returns matching rows, `--describe` (the default) columns, types and statistics. It reads CSV, TSV, Parquet, JSON, JSON Lines and NDJSON. Without uv: `python3 DIR/scripts/quick-query.py --site "$(node DIR/scripts/deps.mjs py)" <file> …`.

## References

| Read | When |
|---|---|
| `references/execution-surfaces.md` | before the first query: the kernels, their protocol, one-shots, when to change surface |
| `references/polars-lane.md` | DataFrame-shaped work or data beyond memory: the current API, the Arrow handoff |
| `references/placement.md` | heavy or remote data, before the first query: the probe, memory limits, spilling, remote reads |
| `references/visualization.md` | a chart is due: chart types, quality bar, CJK fonts, the look at the picture |
| `references/uv-setup.md` | uv missing or broken |
