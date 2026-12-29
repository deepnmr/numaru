# Driving a debugger through the Debug Adapter Protocol

Most debuggers also speak the Debug Adapter Protocol (DAP): stops, frames, variables and errors arrive as data, not as
a prompt to read. When the debugger has a DAP adapter, drive it with `scripts/dap.mjs` instead of reading the text of
`pdb`, `gdb` or `lldb`. The script has no dependencies and runs with Node or Bun.

| Situation | Use |
|---|---|
| Breakpoints, stepping and variables in Python, Go, Node or native code | `dap.mjs` |
| JavaScript in a browser, or anything Chrome already runs | the DevTools protocol (`runtimes/node.md`) |
| A stripped binary without symbols | `runtimes/native-binary.md` |
| A debugger without any DAP mode | its own prompt, through `bg_run` and `bg_input` |

## Running it

A session lasts, so the script is a loop: it reads one command a line and answers on stdout. Start it with `bg_run`,
send commands with `bg_input`, and set `monitor` on the prefix `STOP:` so that a breakpoint wakes you instead of polling:

```
bg_run   node <skill>/scripts/dap.mjs
monitor  pattern "^(STOP|EXIT|ERR):"
```

| Command | What it does |
|---|---|
| `launch <adapter> [adapter arguments... --] <program> [arguments...]` | starts the adapter on stdio and the program under it. Without `--` the word after the adapter is the program. An adapter ending in `.mjs` or `.js` runs with Node |
| `attach <host:port>` | connects to an adapter that listens on TCP and attaches |
| `break <file>:<line>`, `rmbreak <file>:<line>` | sets or removes a breakpoint; before `launch` it waits and is sent at the start |
| `continue`, `next` (`step` is the same), `stepin`, `stepout`, `pause` | each ends with a `STOP:` line when the program stops again |
| `stack [limit]` | the frames of the stopped thread |
| `scopes` | the scopes of the top frame with their `ref` |
| `vars <ref>` | the variables under a `ref` of `scopes` or of `vars`. Refs hold for one stop only: after every stop, `scopes` first |
| `eval <expression>` | evaluates in the top frame |
| `threads`, `sessions` | the threads, and the state of the session |
| `terminate`, `quit` | ends the program, and the script |

What it prints:

- Tables: tab separated, with a header, at most 100 rows and 32 KB. What is left out is named:
  `TRUNCATED: rows dropped=<n> bytes dropped=<m>`, never cut without a word.
- A stop: `STOP: stopped reason=<why> threadId=<id> <function> at <file>:<line>:<column>`. The end: `EXIT: exited code=<n>`
  or `EXIT: terminated`. Output of the program: `OUT: <text>`.
- An error is one line, `ERR: <kind> <message>`, and the kind says what to do: `invalid-args` (correct the command),
  `no-session` (launch or attach first, or stop the program), `adapter-failed` (install or name the adapter),
  `unverified-breakpoint` (the line has no code, or the program is built without debug information), `timeout` (the
  session is still there; look why the adapter is slow), `terminated` (start again), `adapter-error` (read its message).
- Every request waits `DAP_TIMEOUT_MS` (15000) at most. `DAP_DEBUG=1` writes every message of the protocol to stderr, for
  an adapter that misbehaves.

The script already allows for these adapters: debugpy wants `console: "internalConsole"` and sends `initialized` only
after the launch request, so the launch is sent first and its answer awaited last. lldb-dap may answer a launch that
worked with `success: false`, and names thread 0 at a stop: the events count, and the thread is asked for.

## Adapters

| Runtime | Adapter | Start | Tried with this script |
|---|---|---|---|
| Python | debugpy (`pip install debugpy`) | `launch python -m debugpy.adapter -- app.py` | yes, debugpy 1.6.7: stop, stack, scopes, vars, eval, next, output, exit |
| C, C++, Rust, Swift, Zig | lldb-dap (Xcode or LLVM; on macOS `xcrun -f lldb-dap` gives its path) | `launch /path/to/lldb-dap ./app` | the protocol up to the start of the program; macOS refused the debugging itself (below) |
| C, C++, Rust | gdb 14 and later | `launch gdb -i=dap -- ./app` | no |
| .NET | netcoredbg | `launch netcoredbg --interpreter=vscode -- app.dll` | no |

Delve (`dlv dap`) and js-debug listen on TCP and expect the client to send its launch there; `attach` sends an attach
request only, so for them use their own clients (`runtimes/go.md`, `runtimes/node.md`) until that is tried.

No adapter: install the one of the table, rather than falling back to reading a prompt.

On macOS a native program can be debugged only with the permission of the person: with Developer Mode off, lldb and
lldb-dap fail in a session without a screen ("cannot get permission to debug processes", through lldb-dap
`configurationDone: Resume timed out`). Ask the person to run `DevToolsSecurity -enable` or to allow it once; Python and
Node programs do not need it.

## Example (Python)

```
break calc.py:2
launch python -m debugpy.adapter -- calc.py
STOP: stopped reason=breakpoint threadId=1 add at /work/calc.py:2:1
scopes
vars 7
eval a + b
next
continue
OUT: 15
EXIT: exited code=0
quit
```

The breakpoints, the adapter process and any wrapper script go into `.debug-journal.md` before they exist; `terminate`
and `quit` end the session, and the journal is emptied at the end, as the skill says.
