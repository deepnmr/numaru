# Placement: where the computation lives

`DIR` is the folder of the skill. Decide this before touching the data. A wrong choice costs minutes (a file scanned again for each of ten queries) or the machine (a dataset larger than memory loaded and swapped).

## The probe, once, first

```bash
node DIR/scripts/probe.mjs data.csv events.parquet
```

It prints, as JSON: free and total memory, a quarter of the free memory, cores, free disk in the working folder and in the temp folder, and for each file its size, the range it may take once loaded, and a placement. The rows come from a scan in the kernel when they matter:

```python
duckdb.sql("SELECT count(*) FROM 'data.csv'").fetchone()   # streams; loads nothing
```

How data grows when loaded: CSV and JSON usually 2 to 5 times their file size (text columns dominate); Parquet less predictably, since compressed columns can grow tenfold. Estimate the working set from the columns the question touches, decompressed, not from the file size. The probe's range is for the whole file; selecting few columns shrinks it.

| Probe says | Means |
|---|---|
| `memory` | even the high estimate fits in a quarter of free memory |
| `memory if only the needed columns are loaded, else stream` | the whole file may not fit comfortably; prune columns at load time or stream |
| `stream` | even the low estimate exceeds free memory: never load it |

## In memory: load once, then iterate

When the working set stays within about 25 % of free memory *and* the session will run more than one query, load once (`CREATE TABLE t AS SELECT …` in DuckDB, or a collected Polars frame) and query that. One scan up front turns each later query from a rescan into milliseconds. Prune while loading: only the needed columns, obvious junk rows filtered out, so the table in memory is the working set and not the raw file.

## In place or streaming: one pass, or larger than memory

- **A single question:** query the file directly (`FROM 'data.csv'`). Loading it first is pure waste.
- **Larger than memory, SQL-shaped:** cap DuckDB and let it spill to disk. The probe suggests values (half of the free memory, a folder in temp):

  ```sql
  SET memory_limit = '4GB';
  SET temp_directory = '/tmp/duckdb_spill';
  ```

  Aggregations, sorts and window functions then run out of core: slower, but bounded. Check that the temp folder's disk has room for the spill.
- **Larger than memory, DataFrame-shaped:** a lazy Polars plan with `collect(engine="streaming")` in the kernel, or in a uv one-shot where no kernel runs. See `polars-lane.md`.
- **Hand-written loops over chunks** (read N rows, process, repeat) are the last resort: the engines' own out-of-core paths are faster and simpler.

Delete the spill folder when the work is done.

## Remote, in place: send the query to the data

- **Files behind https or S3:** DuckDB's httpfs extension reads Parquet and CSV remotely and pushes projection and filters down:

  ```sql
  INSTALL httpfs; LOAD httpfs;      -- once per environment; recent versions load it by themselves
  SELECT region, SUM(amount) AS total
  FROM 'https://example.com/sales.parquet'
  WHERE sale_date >= DATE '2026-01-01'
  GROUP BY region;
  ```

  Only the referenced columns and the row groups whose statistics can match cross the network, not the file. For private S3 buckets create a secret (`CREATE SECRET (TYPE s3, PROVIDER credential_chain)`) instead of pasting keys into queries.
- **Data in a database** (Postgres, MySQL, a warehouse): write the aggregation in its SQL and bring back the rows of the answer. Do not dump the table to group it here, and do not run heavy queries on a production server without asking; a replica or a limit on the time (`SET statement_timeout`) is the usual way.
- **Data on another machine you can run commands on** (a worker with more memory, a host next to the data): run the query there and bring back the aggregate. A group-by result is kilobytes; the source is gigabytes.
- **Rule:** result much smaller than the data, move the query. Many local iterations over one slice, move a pruned copy of that slice once, then work on it in memory.

## Hardware

- Both engines use every core by default. Leave that alone except on shared machines: `SET threads = 8` in DuckDB, `POLARS_MAX_THREADS=8` in the environment before Polars is imported.
- On machines tight on memory, lasting swap is the failure to avoid. When the probe puts the working set close to free memory, choose streaming, not hope.
