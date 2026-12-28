#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.10"
# dependencies = ["duckdb", "polars", "pyarrow"]
# ///
"""Answer one question about a data file without writing code.

    uv run quick-query.py <file> "SELECT ... FROM data ..."   SQL through DuckDB
    uv run quick-query.py <file> --filter "amount > 100"      rows that match a Polars SQL expression
    uv run quick-query.py <file> --describe                   columns, types and statistics (also the default)

In SQL the file is the table `data`; `df` and the file's own name work as well. CSV, TSV,
Parquet, JSON, JSON Lines and NDJSON are read. Without uv, pass --site <folder printed by
`node deps.mjs py`> to python3.
"""

import argparse
import os
import sys
import time

READERS = {".csv": "read_csv", ".tsv": "read_csv", ".parquet": "read_parquet", ".json": "read_json", ".jsonl": "read_json", ".ndjson": "read_json"}


def arguments(argv):
    parser = argparse.ArgumentParser(prog="quick-query.py", description="Query a data file with DuckDB SQL or a Polars filter.")
    parser.add_argument("file")
    parser.add_argument("sql", nargs="?", help="SQL; the file is the table data")
    parser.add_argument("-f", "--filter", dest="where", help="Polars SQL expression, for example 'amount > 100'")
    parser.add_argument("-d", "--describe", action="store_true", help="columns, types and statistics")
    parser.add_argument("-n", "--rows", type=int, default=50, help="rows to print (default 50)")
    parser.add_argument("--site", action="append", default=[], help="a folder with the packages, first on sys.path")
    return parser.parse_args(argv)


def fail(message):
    print(message, file=sys.stderr)
    raise SystemExit(1)


def lazy(path, suffix):
    import polars as pl

    if suffix in (".csv", ".tsv"):
        return pl.scan_csv(path, separator="\t" if suffix == ".tsv" else ",")
    if suffix == ".parquet":
        return pl.scan_parquet(path)
    if suffix in (".jsonl", ".ndjson"):
        return pl.scan_ndjson(path)
    return pl.read_json(path).lazy()


def show(frame, rows, started):
    import polars as pl

    with pl.Config(tbl_rows=rows, tbl_cols=-1, fmt_str_lengths=60, tbl_width_chars=200):
        print(frame)
    print(f"{frame.height} rows x {frame.width} columns, {time.perf_counter() - started:.2f}s")


def main(argv):
    options = arguments(argv)
    for site in reversed(options.site):
        sys.path.insert(0, os.path.abspath(site))
    path = os.path.abspath(options.file)
    suffix = os.path.splitext(path)[1].lower()
    if not os.path.isfile(path):
        fail(f"no such file: {options.file}")
    if suffix not in READERS:
        fail(f"{suffix or 'this file'} is not read here; export Excel and other formats to CSV or Parquet first")
    try:
        import duckdb
        import polars as pl
    except ImportError as error:
        fail(f"{error.name} is missing: run with `uv run`, or pass --site <folder from `node deps.mjs py`>")
    started = time.perf_counter()
    if options.sql:
        connection = duckdb.connect()
        quoted = path.replace("'", "''")
        stem = os.path.splitext(os.path.basename(path))[0].replace('"', '""')
        for name in dict.fromkeys(["data", "df", stem]):
            connection.execute(f"CREATE VIEW \"{name}\" AS SELECT * FROM {READERS[suffix]}('{quoted}')")
        show(connection.sql(options.sql).pl(), options.rows, started)
    elif options.where:
        show(lazy(path, suffix).filter(pl.sql_expr(options.where)).collect(), options.rows, started)
    else:
        plan = lazy(path, suffix)
        schema = plan.collect_schema()
        count = plan.select(pl.len()).collect().item()
        print(f"{os.path.basename(path)}: {count} rows x {len(schema)} columns")
        for name, kind in schema.items():
            print(f"  {name}: {kind}")
        show(plan.describe(), options.rows, started)


if __name__ == "__main__":
    main(sys.argv[1:])
