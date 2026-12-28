# Tabular data: Polars and DuckDB

## Rule

pandas is banned. Use Polars (together with numpy) and DuckDB. pandas runs 10-50x slower, its typing is weaker, and current Python data tooling has left it behind.

## Which engine for which job

| Task | Engine | Reason |
|---|---|---|
| Query a `.csv`, `.parquet` or `.json` file in place | DuckDB | Nothing is loaded into memory; plain SQL |
| Open a `.duckdb` file | DuckDB | It is the native format |
| Filtering, at any size | Polars | 128x faster than DuckDB here |
| Sorting | Polars | 12x faster |
| Joins across several tables | DuckDB | 3x faster and more join kinds |
| Large GROUP BY aggregations | DuckDB | 4x faster on big data |
| Window functions | Polars | 3-5x faster |
| Pivot, melt, string work | Polars | 2x faster |
| Data bigger than RAM | Polars streaming, or DuckDB out-of-core | Both cope with out-of-memory sizes |
| Pipelines that mix these | Both, handing frames over through Arrow without copies | Play each engine to its strength |

For detailed per-operation benchmarks, out-of-memory strategies and full execution templates, use a `data-scientist` skill if one is installed; it is the authority on the performance figures.

## Imports

```python
import duckdb
import numpy as np
import polars as pl
```

## Querying a file with DuckDB, nothing loaded

```python
spend = duckdb.sql("""
    SELECT supplier, SUM(cost) AS spent
    FROM 'purchases.csv'
    WHERE ordered_on >= '2026-01-01'
    GROUP BY supplier
    ORDER BY spent DESC
""").pl()  # hands back a Polars frame without copying
```

`.pl()` yields Polars. `.df()` would yield pandas, so never call `.df()`.

## Lazy Polars

```python
top = (
    pl.scan_csv("purchases.csv")        # builds a plan, reads nothing yet
    .filter(pl.col("state") == "open")
    .filter(pl.col("cost") > 1000)
    .sort("cost", descending=True)
    .head(100)
    .collect()                          # optimise the plan, then run it
)
```

Prefer `scan_*` to `read_*` for files. For frames already in memory, call `lazy()` and finish with `collect()`. Polars optimises the whole plan before running it: predicate pushdown, projection pushdown, common subexpression elimination.

## Data that does not fit in memory

```python
per_supplier = (
    pl.scan_csv("all_purchases.csv")
    .filter(pl.col("active"))
    .group_by("supplier")
    .agg([
        pl.sum("cost").alias("spent"),
        pl.len().alias("orders"),
    ])
    .collect(streaming=True)
)
```

## Mixed pipeline (the usual real shape)

```python
# Step 1, DuckDB: the joins (3x faster).
wide = duckdb.sql("""
    SELECT s.*, w.country, i.family
    FROM 'shipments.parquet' s
    JOIN 'warehouses.parquet' w ON s.warehouse_id = w.id
    JOIN 'items.parquet'      i ON s.item_id      = i.id
""").pl()

# Step 2, Polars: filter and derive columns (128x and 2x faster).
priced = wide.filter(pl.col("cost") > 100).with_columns([
    (pl.col("cost") * 1.1).alias("cost_with_duty"),
])

# Step 3, DuckDB: final aggregation (4x faster). Register the Polars frame under a name.
duckdb.register("priced", priced)
summary = duckdb.sql("""
    SELECT country, family, SUM(cost_with_duty) AS landed_cost
    FROM priced
    GROUP BY country, family
    ORDER BY landed_cost DESC
""").pl()
```

## Types in Polars

Give Polars the schema when reading, and use `.cast()` when converting on purpose. Keep implicit coercion out of hot paths.

```python
purchases = pl.read_csv(
    "purchases.csv",
    schema_overrides={"cost": pl.Float64, "id": pl.Int64, "ordered_on": pl.Date},
)
```

basedpyright reads the type information that ships inside polars (`polars-stubs`). No separate stub package is needed.

## pandas habits translated

| pandas | Polars |
|---|---|
| `df.iloc[5]` | `df.row(5)` for a named tuple, `df[5]` for a one-row frame |
| `df.loc[df["x"] > 5]` | `df.filter(pl.col("x") > 5)` |
| `df["x"].apply(fn)` | native expressions; `df["x"].map_elements(fn)` only as the slow fallback |
| `df.merge(...)` | `df.join(other, on="key")` |
| `df.groupby(...).agg(...)` | `df.group_by(...).agg(...)` |
| `pd.read_csv(...).dtypes` | `pl.read_csv(...).schema` |
| `df.to_dict("records")` | `df.to_dicts()` |

## Sources

- Polars: <https://docs.pola.rs>
- DuckDB Python API: <https://duckdb.org/docs/api/python/overview>
- For the in-depth version, a `data-scientist` skill, where available
