"""A Python session that stays alive between questions, driven through stdin.

Start it as a background job and send cells to its stdin. A cell is any number of lines
followed by a line that is exactly %%. Names, imports, loaded tables and open DuckDB
connections live on until the job ends. After each cell the kernel prints one line

    %%done <cell number> ok|error <seconds>s

so a reader knows the output of that cell is complete. The value of a last line that is an
expression is printed, as in a notebook. --site DIR puts a package folder first on sys.path
(the folder printed by `node deps.mjs py`); it may be given more than once.
"""

import ast
import linecache
import os
import sys
import time
import traceback

os.environ.setdefault("MPLBACKEND", "Agg")
END = "%%"


def run(source, name, scope):
    linecache.cache[name] = (len(source), None, source.splitlines(True), name)
    tree = ast.parse(source, name, "exec")
    last = tree.body[-1] if tree.body else None
    if isinstance(last, ast.Expr):
        tree.body.pop()
        exec(compile(tree, name, "exec"), scope)
        value = eval(compile(ast.Expression(last.value), name, "eval"), scope)
        if value is not None:
            print(repr(value))
    else:
        exec(compile(tree, name, "exec"), scope)


def report(name):
    kind, error, frames = sys.exc_info()
    while frames is not None and frames.tb_frame.f_code.co_filename != name:
        frames = frames.tb_next
    traceback.print_exception(kind, error, frames, file=sys.stdout)


def main(arguments):
    sites = [arguments[index + 1] for index, item in enumerate(arguments[:-1]) if item == "--site"]
    for site in reversed(sites):
        sys.path.insert(0, os.path.abspath(site))
    sys.stdout.reconfigure(line_buffering=True)
    sys.stderr = sys.stdout
    scope = {"__name__": "__kernel__"}
    print(f"%%ready python {sys.version.split()[0]} {sys.executable}")
    lines, count = [], 0
    for line in sys.stdin:
        if line.rstrip("\r\n") != END:
            lines.append(line)
            continue
        count += 1
        started, state = time.perf_counter(), "ok"
        try:
            run("".join(lines), f"<cell {count}>", scope)
        except SystemExit:
            print(f"%%done {count} ok {time.perf_counter() - started:.3f}s")
            return
        except BaseException:
            state = "error"
            report(f"<cell {count}>")
        lines = []
        print(f"%%done {count} {state} {time.perf_counter() - started:.3f}s")


if __name__ == "__main__":
    main(sys.argv[1:])
