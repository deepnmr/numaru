# Python

For CPython 3.9 and later, pytest, asyncio, Django and FastAPI: how to find the interpreter that really runs, the ways to stop it, what to ask it, and where Python hides errors.

## Before you attach

Find out which interpreter and which environment will execute the code. A breakpoint in the wrong virtualenv is a breakpoint that never fires.

```bash
command -v python python3; python3 --version
python3 -c 'import sys; print(sys.executable, sys.prefix)'
ls -1 pyproject.toml poetry.lock uv.lock Pipfile.lock .python-version requirements*.txt 2>/dev/null
python3 -m pip list 2>/dev/null | grep -iE '^(ipdb|pudb|debugpy|py-spy|memray)\b'
```

asyncio has no version of its own; the Python version decides its behaviour.

Wrappers change where flags land:

| Wrapper | What to know |
|---|---|
| `poetry run python …` | flags after `python` reach Python; flags before `run` belong to poetry |
| `uv run python …` | the same; when flags collide write `uv run -- python -X dev …` |
| `pipenv run python …` | the same as poetry |
| `./manage.py …` (Django) | the shebang picks the interpreter; check that it is the project's venv |
| `pytest` | `conftest.py` runs during collection, before any test; see the pytest section |

## Four ways in

| Way | Use it when | How |
|---|---|---|
| `breakpoint()` in the source | you may edit and restart; the most reliable | add the call, run as usual; it starts pdb |
| `python3 -m pdb script.py args` | the source stays untouched; stops before the first line | `c` to run on, or set `b` first |
| post-mortem | the exception already happened | `python3 -m pdb -c continue script.py` stops at the uncaught exception; in a REPL `import pdb; pdb.pm()` |
| debugpy | remote host, container, IDE, or a scripted client | `python3 -m debugpy --listen 127.0.0.1:5678 --wait-for-client script.py` |

debugpy speaks the Debug Adapter Protocol. Its answers (stopped events, stack frames, variables) are structured data, so a program can drive it without reading a prompt meant for people. When the debugging is done by an agent, a DAP client against debugpy is the better boundary; pdb only offers text that has to be scraped.

### Interactive debuggers in numaru

pdb and ipdb read lines, so they work in a `bg_run` job: start the program there, send commands with `bg_input` (end each with a newline), read the answer with `bg_output`. pudb draws a full screen and needs a real terminal; run it in tmux or let the user drive it. Pytest's capture also eats the prompt; see below.

### ipdb and pudb

- **ipdb**: pdb with completion and colour. `PYTHONBREAKPOINT=ipdb.set_trace`, or `import ipdb; ipdb.set_trace()`.
- **pudb**: a full-screen debugger with stack and locals side by side. `PYTHONBREAKPOINT=pudb.set_trace`.

Install them in the project's environment only, never into the system Python.

### `PYTHONBREAKPOINT`

`PYTHONBREAKPOINT=ipdb.set_trace` sends every `breakpoint()` to ipdb; `PYTHONBREAKPOINT=0` makes every `breakpoint()` do nothing. Note the variable in the debug journal and unset it during cleanup.

## pdb at the prompt

| Command | Does |
|---|---|
| `l` / `ll` | source around the line / the whole function |
| `n` / `s` / `r` | next line / step into / run until the function returns |
| `c` | continue |
| `b`, `b 42`, `b mod.func`, `b 42, x > 3` | list, set by line, by function, with a condition |
| `cl 2` | clear breakpoint 2 |
| `w`, `u`, `d` | where am I; one frame up; one down |
| `a` | arguments of this frame |
| `p expr`, `pp expr` | print, pretty-print |
| `!stmt` | run a statement, for example `!x = 5` |
| `display expr` | show the value each time execution stops here |
| `interact` | a full Python console with the frame's names |
| `q` | quit; the program is killed |

`interact` saves the most time: one console with all locals instead of twenty `p` commands. Leave it with Ctrl-D (or send EOF), which returns to pdb.

## pytest

| Goal | Command |
|---|---|
| debugger at the first failure | `pytest --pdb -x` |
| debugger at the start of each test | `pytest --trace` |
| one test, prints visible | `pytest --pdb -x -s path/test_mod.py::test_name` |
| use ipdb | `pytest --pdb --pdbcls=IPython.terminal.debugger:TerminalPdb` |
| a fixture or `conftest.py` | put `breakpoint()` in it and start `pytest -s`, or `python3 -m pdb -m pytest …` |

pytest captures stdout and stderr. A `breakpoint()` inside a test without `-s` looks like a hang: the prompt is there, but captured. Always add `-s` when the source has breakpoints.

## asyncio

Most Python sessions that go wrong go wrong here.

**Breakpoints in coroutines.** `breakpoint()` works in an `async def`, but stepping across an `await` lands in the event loop. Put the breakpoint right after the `await` whose result you doubt, not inside the awaited function. To look at another coroutine without running it to the end, create a task in the paused frame (`!t = asyncio.ensure_future(fn())`) and inspect `t` without awaiting it; it runs only when the loop gets control again.

**Debug mode.** `PYTHONASYNCIODEBUG=1 python3 script.py` (or `python3 -X dev`) reports coroutines that were never awaited, callbacks slower than 100 ms and task exceptions that nobody retrieved. Switch it on whenever the bug has to do with timing or async.

**`gather` stops at the first error.** `asyncio.gather(a, b)` raises the first exception it sees; the others are lost from view (and with a `TaskGroup` the rest is cancelled). To see every result and error, use `gather(..., return_exceptions=True)` and look at each element.

**A task nobody awaits.** `asyncio.create_task(work())` without keeping the task: its exception appears only as "Task exception was never retrieved" when the task is collected, often much later or never. The loop may even drop the task before it finishes. Keep a reference, await it, or add `task.add_done_callback(...)`; `loop.set_exception_handler(...)` makes the leftovers loud.

## debugpy for remote, container and IDE

From the command line, see the table above. In code:

```python
import debugpy
debugpy.listen(("127.0.0.1", 5678))
debugpy.wait_for_client()   # blocks until a client attaches
debugpy.breakpoint()        # stops here once a client is attached
```

A VS Code attach entry is `{"name": "attach", "type": "debugpy", "request": "attach", "connect": {"host": "localhost", "port": 5678}}` (older extensions call the type `python`). Listen on `0.0.0.0` only inside a container whose port you publish, never on a shared host. Journal the port and the edit.

## Slow or stuck: sample, do not stop

For a hang or a slow path, a debugger changes the timing it should explain. Sample the running process instead:

| Tool | Command | Shows |
|---|---|---|
| py-spy | `py-spy dump --pid <pid>` | the stack of every thread right now; often enough for a hang |
| py-spy | `py-spy top --pid <pid>` | a live top of functions |
| py-spy | `py-spy record -o profile.svg --pid <pid>` | a flame graph |
| memray | `memray run script.py`, then `memray stats <out>.bin` or `memray flamegraph <out>.bin` | who allocates the memory |

On Linux py-spy may need `sudo` or `ptrace` permission to read another process.

## Where Python hides errors

Check these in the code path before you believe a quiet success:

| Pattern | What disappears |
|---|---|
| `except: pass`, `except Exception: pass` | every error; the bare form even KeyboardInterrupt and SystemExit |
| `contextlib.suppress(Exception)` | the same, often wider than intended |
| `logging.exception(...)` on a logger with only a `NullHandler`, with `propagate = False` and no handler, or with a level above ERROR | the message: it is logged to nowhere |
| `asyncio.create_task(...)` not kept | the task's exception, or the task itself |
| `d.get("key")` on a missing key | the absence; `None` flows on |
| `subprocess.run(..., check=False)` without looking at `returncode` | the failure of the child |
| Django `transaction.atomic()` inside a wide `except` | the rollback |
| `queue.get(block=False)` with `except queue.Empty: pass` | work that was polled and dropped |

When you meet one on the path, make it loud for the session (`raise`, or a log line marked `DEBUG`), journal it and remove it at cleanup.

## Cleanup

```bash
git diff | grep -nE 'breakpoint\(\)|import (i|pu)?pdb|set_trace\(|debugpy\.' # must print nothing that is not part of the fix
unset PYTHONBREAKPOINT PYTHONASYNCIODEBUG
pkill -f 'debugpy' || true
ss -ltnp 2>/dev/null | grep ':5678' || lsof -iTCP:5678 -sTCP:LISTEN -nP 2>/dev/null   # the port must be free
```

Revert debug edits from the journal file by file instead of `git checkout` of whole files that also hold the fix. Stop the `bg_run` jobs you started with `bg_kill`.
