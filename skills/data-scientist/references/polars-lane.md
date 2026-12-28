# Polars in the Python kernel

When the work is shaped like a DataFrame, Polars is the engine, and it runs in the same Python kernel as DuckDB. The `uv run --with polars --with pyarrow …` start of the kernel brings it along; a kernel on another interpreter gets it from the cache folder (`DIR` is the folder of the skill):

```bash
python3 DIR/scripts/kernel.py --site "$(node DIR/scripts/deps.mjs py python3)"
```

From then on Polars lives across cells like every resident engine: lazy plans, intermediate frames and the handoff to DuckDB stay in memory, with no process started per question.

## When Polars beats DuckDB SQL

- Chains of transformations: many derived columns, conditions per column, string pipelines. A `with_columns` chain reads and optimises better than nested `SELECT`s.
- Reshaping: `unpivot` and `pivot` instead of SQL contortions.
- Pipelines larger than memory: the streaming engine runs lazy plans in batches.
- Feature engineering with many windows: `over()`.

Work shaped like SQL (joins, aggregation, quick questions) stays in DuckDB. Mixed pipelines hand frames across without copying (below) instead of forcing one engine to do everything.

## Today's API

Most examples in circulation use names from before 1.0. Polars 2 removed them; they now fail with an error that names the replacement. Write:

| Write | Not |
|---|---|
| `pl.scan_csv` / `pl.scan_parquet` / `pl.scan_ndjson`, then `.collect()` | eager `pl.read_*` on large files |
| `.group_by(...)` | `.groupby(...)` |
| `pl.len()` | `pl.count()` for the number of rows |
| `.collect(engine="streaming")` | `.collect(streaming=True)` |
| `.unpivot(index=…, on=…)` | `.melt(id_vars=…, value_vars=…)` |

Lazy first. `scan_*` builds a plan, pushes filters and column selection down into the file read, and runs once at `.collect()`. Eager `read_*` is for small files that are changed interactively.

```python
top = (
    pl.scan_csv("data.csv")
    .filter(pl.col("value") > 100)
    .group_by("category")
    .agg(total=pl.col("value").sum(), rows=pl.len())
    .sort("total", descending=True)
    .collect()
)
```

`plan.explain()` shows the optimised plan, including which filters reached the scan.

## Handoff to and from DuckDB

Both speak Arrow, so passing a frame costs no serialisation. In the kernel:

```python
import duckdb
joined = duckdb.sql("SELECT * FROM 'orders.csv' AS o JOIN 'items.csv' AS i USING (id)").pl()
priced = joined.with_columns(revenue=pl.col("qty") * pl.col("price"))
duckdb.register("priced", priced)
by_category = duckdb.sql("SELECT category, SUM(revenue) AS total FROM priced GROUP BY 1").pl()
```

- `.pl()` needs pyarrow. Both kernel starts provide it; without it the call raises `ModuleNotFoundError`.
- Never `.df()`: it needs pandas, fails without it, and pandas is not used here.
- DuckDB returns `SUM` over integer columns as HUGEINT, which arrives in Polars as `decimal[38,0]`. Cast in SQL (`SUM(v)::BIGINT`) or in Polars (`.cast(pl.Int64)`) when later steps expect integers.

## Streaming beyond memory

```python
active = (
    pl.scan_parquet("huge.parquet")
    .filter(pl.col("status") == "active")
    .group_by("region")
    .agg(pl.len())
    .collect(engine="streaming")
)
```

Only lazy plans stream. Keep the plan lazy from scan to the final `collect`; a `.collect()` in the middle turns the rest into eager pieces that must fit in memory. `sink_parquet("out.parquet")` instead of `collect` writes a result that is itself too large to hold.

## Without a kernel (uv one-shot)

Where no background job can run, the same code runs once per process. Put several questions in one process, since each run pays for start and imports:

```bash
uv run --with polars --with pyarrow --with duckdb python -c "
import duckdb, polars as pl
frame = duckdb.sql(\"SELECT * FROM 'data.csv'\").pl()
print(frame.group_by('category').agg(pl.len()).sort('category'))
print(frame.select(pl.col('value').mean()))
"
```
