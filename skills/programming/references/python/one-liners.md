# Single-File Scripts (PEP 723 + uv)

A script that declares its own dependencies runs with no environment setup at all. With that,
the old reason to write small tools in Go or Bash is gone.

**Rule: EVERY `.py` script, even a throwaway one, MUST carry PEP 723 inline metadata and the
usage comment block.** No venv, no requirements.txt, no setup.py. The script is its own
environment spec.

## Two ways to run

### A: ad-hoc `uv run` from the terminal

```bash
uv run --with rich --with httpx2 python -c "
from rich import print
import httpx2
print(httpx2.get('https://api.github.com').json())
"
```

For one-shot commands you will not keep. Repeat `--with PKG` as often as needed.

### B: PEP 723 file with a shebang (the standard form)

An ordinary `.py` file whose metadata lives in a comment block. uv reads it, builds a cached
throwaway venv and runs the file.

```python
#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "rich",
#     "httpx2[http2,brotli,zstd]",
# ]
# ///

# ─── How to run ───
# uv runs this file in a throwaway environment built from the block above,
# so no virtualenv and no pip install are needed.
#   uv run rates.py
#   chmod +x rates.py && ./rates.py    # or straight through the shebang
# Without uv, install it first: curl -LsSf https://astral.sh/uv/install.sh | sh
# ──────────────────

from __future__ import annotations

import httpx2
from rich import print as rprint


def main() -> None:
    with httpx2.Client(follow_redirects=True, http2=True) as client:
        reply = client.get("https://api.github.com")
        reply.raise_for_status()
        rprint(reply.json())


if __name__ == "__main__":
    main()
```

### Required parts, in this order

1. **Shebang** `#!/usr/bin/env -S uv run --script`.
2. **PEP 723 block** `# /// script` ... `# ///` with `requires-python` and `dependencies`.
3. **Usage block** explaining how to get uv and how to run the file. Take the template below
   word for word.
4. **`from __future__ import annotations`** as the first import.
5. **Entry guard** `if __name__ == "__main__": main()`.

### The usage block is NOT optional

```python
# ─── How to run ───
# uv runs this file in a throwaway environment built from the block above,
# so no virtualenv and no pip install are needed.
#   uv run <SCRIPT_NAME>.py [ARGS]
#   chmod +x <SCRIPT_NAME>.py && ./<SCRIPT_NAME>.py    # or straight through the shebang
# Without uv, install it first: curl -LsSf https://astral.sh/uv/install.sh | sh
# ──────────────────
```

Put the real file name in place of `<SCRIPT_NAME>`, and describe the arguments when the script
takes any. The block sits right after the closing `# ///` line and before the first import.

**Why it is required:** whoever gets the file (a colleague, CI, you in six months) has to be
able to run it without looking anything up. The comment is the documentation.

The uv install line is there for the human reader. The agent never runs it itself; if `uv` is
missing, tell the user that command.

## Scaffolding

`scripts/new-script.mjs` writes a new PEP 723 script with all of the boilerplate filled in:

```bash
# extra dependencies
node <skill>/scripts/new-script.mjs invoice_dump --deps "polars" "duckdb" "rich"

# a chosen target path
node <skill>/scripts/new-script.mjs invoice_dump --output ./scripts/invoice_dump.py

# default: a temporary folder
node <skill>/scripts/new-script.mjs invoice_dump
```

## Typical dependency lines

| Purpose | `dependencies` entries |
|---|---|
| HTTP API client | `"httpx2[http2,brotli,zstd]"` |
| Data crunching | `"polars"`, `"duckdb"` |
| CLI tool | `"typer"`, `"rich"` |
| Scraping | `"httpx2[http2,brotli,zstd]"`, `"selectolax"` |
| Watching files | `"watchfiles"` |
| Pretty JSON | `"rich"` |
| AI / LLM | `"httpx2[http2,brotli,zstd]"`, `"pydantic-ai"` |

## Worked examples

### Fetch a URL and print the JSON

```python
#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "rich",
#     "httpx2[http2,brotli,zstd]",
# ]
# ///

# ─── How to run ───
# 1. Get uv: curl -LsSf https://astral.sh/uv/install.sh | sh
# 2. Run: uv run show_json.py https://api.github.com/repos/pydantic/httpx2
# ──────────────────

from __future__ import annotations

import sys

import httpx2
from rich import print as rprint


def main() -> None:
    target = sys.argv[1] if len(sys.argv) > 1 else "https://api.github.com"
    with httpx2.Client(follow_redirects=True, http2=True) as client:
        reply = client.get(target)
        reply.raise_for_status()
        rprint(reply.json())


if __name__ == "__main__":
    main()
```

### Convert CSV to Parquet

```python
#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "rich",
#     "typer",
#     "polars",
# ]
# ///

# ─── How to run ───
# 1. Get uv: curl -LsSf https://astral.sh/uv/install.sh | sh
# 2. Run: uv run to_parquet.py invoices.csv invoices.parquet
# ──────────────────

from __future__ import annotations

from pathlib import Path

import polars as pl
import typer
from rich import print as rprint


def main(source: Path, target: Path | None = None) -> None:
    """Write a CSV file out as Parquet."""
    dest = target or source.with_suffix(".parquet")
    frame = pl.read_csv(source)
    frame.write_parquet(dest)
    rprint(f"[green]✓[/green] {source} → {dest}: {frame.height} rows")


if __name__ == "__main__":
    typer.run(main)
```

### Latency benchmark

```python
#!/usr/bin/env -S uv run --script
# /// script
# requires-python = ">=3.13"
# dependencies = [
#     "anyio",
#     "rich",
#     "httpx2[http2,brotli,zstd]",
# ]
# ///

# ─── How to run ───
# 1. Get uv: curl -LsSf https://astral.sh/uv/install.sh | sh
# 2. Run: uv run latency.py https://ledger.example.com/health 50
# ──────────────────

from __future__ import annotations

import socket
import sys
import time

import anyio
import httpx2
from rich import print as rprint


async def main() -> None:
    target = sys.argv[1] if len(sys.argv) > 1 else "https://api.github.com"
    rounds = int(sys.argv[2]) if len(sys.argv) > 2 else 20

    timeout = httpx2.Timeout(connect=5.0, read=30.0, write=10.0, pool=10.0)
    limits = httpx2.Limits(max_connections=200, max_keepalive_connections=40, keepalive_expiry=30.0)
    transport = httpx2.AsyncHTTPTransport(
        limits=limits,
        http2=True,
        retries=3,
        socket_options=[(socket.IPPROTO_TCP, socket.TCP_NODELAY, 1)],
    )

    async with httpx2.AsyncClient(follow_redirects=True, timeout=timeout, transport=transport) as client:
        for _ in range(3):  # warm the pool
            await client.get(target)

        began = time.perf_counter()
        for _ in range(rounds):
            reply = await client.get(target)
            assert reply.status_code == 200
        spent = time.perf_counter() - began

    mean_ms = spent / rounds * 1000
    rprint(f"[bold]{target}[/bold]: mean {mean_ms:.1f} ms across {rounds} calls, {spent:.2f} s total, {reply.http_version}")


if __name__ == "__main__":
    anyio.run(main)
```

## Anti-patterns

| Instead of | Write |
|---|---|
| `pip install httpx2 && python script.py` | just `uv run script.py` |
| a `requirements.txt` next to the script | PEP 723 inline metadata |
| `python -m venv .venv && ...` | let `uv run --script` handle it |
| a script with no usage comment | always add the "How to run" block |
| `import asyncio; asyncio.run(main())` | `import anyio; anyio.run(main)` |
| a bare `httpx2.AsyncClient()` | the full production defaults from `references/python/httpx2-optimization.md` |

## References

- PEP 723, inline script metadata: <https://peps.python.org/pep-0723/>
- uv guide to `run --script`: <https://docs.astral.sh/uv/guides/scripts/>
- Original article: <https://www.cottongeeks.com/articles/2025-06-24-fun-with-uv-and-pep-723>
- One-shot Python tools, by Simon Willison: <https://simonwillison.net/2024/Dec/19/one-shot-python-tools/>
