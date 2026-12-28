# Go

For goroutines, Delve (`dlv`), pprof and the race detector. Most Go bugs are a goroutine that quietly does the wrong thing, waits forever, or never ends.

## Before you attach

```bash
go version; head -5 go.mod
command -v dlv && dlv version
grep -rnE '^//go:build|^// \+build' --include='*.go' . | head
grep -rnE '"net/http/pprof"|"runtime/pprof"' --include='*.go' . | head -3
```

Build tags decide which files are compiled. A breakpoint in a file the tags exclude can never stop.

## Delve, not gdb

The Go compiler writes DWARF, but gdb does not understand goroutines, the scheduler or interface values, and prints wrong or empty values for them. The tool is `dlv`.

### Ways to start

| Goal | Command |
|---|---|
| build and run under the debugger | `dlv debug ./cmd/server -- --port=8080` (program flags after `--`) |
| a package's tests | `dlv test ./internal/handler -- -test.run TestLogin` |
| an existing binary | `dlv exec ./bin/server` (build it as below first) |
| a running process | `dlv attach "$(pgrep -n server)"` (needs `ptrace` permission) |
| for a DAP client or editor | `dlv dap --listen=127.0.0.1:2345` |
| for a client of Delve's own JSON-RPC API | `dlv debug --headless --listen=127.0.0.1:2345 --api-version=2 --accept-multiclient ./cmd/server` |
| a core dump | `dlv core ./bin/server core.1234` |

Both `dlv dap` and the headless mode give structured answers, unlike reading the `(dlv)` prompt. Choose `dlv dap` when the client speaks the Debug Adapter Protocol, the headless JSON-RPC server for tools built on Delve's API. Port 2345 is the habit, not a default; journal whichever you use. Bind to `127.0.0.1` unless the port is meant to leave the machine.

The `(dlv)` prompt reads lines, so it runs in a `bg_run` job and takes commands through `bg_input`.

### A binary that steps sensibly

Normal builds inline and optimise, so lines jump and variables are missing. For stepping:

```bash
go build -gcflags='all=-N -l' -o ./bin/server ./cmd/server   # -N: no optimisation, -l: no inlining
dlv exec ./bin/server
```

`dlv debug` and `dlv test` already build this way.

### At the `(dlv)` prompt

| Command | Does |
|---|---|
| `b main.main`, `b handler.go:42`, `b pkg/foo.(*Server).Handle` | breakpoints: function, file and line, method |
| `cond 1 len(items) > 10` | make breakpoint 1 conditional |
| `c`, `n`, `s`, `so` | continue, next, step into, step out |
| `bt` (`stack`) | stack of the current goroutine |
| `goroutines`, `goroutine 17`, `goroutine 17 bt` | list goroutines, switch to one, its stack |
| `locals`, `args`, `p expr` | values; `p` understands interfaces, maps and slices |
| `vars ^main\.` | package variables matching a pattern |
| `on 1 print req.URL.Path` | print automatically every time breakpoint 1 stops |
| `trace pkg.Func` | log each call without stopping, a log point |
| `regs` | registers, seldom needed in Go |

`trace` and `on … print` are used too little: they give a log line at a place without a code edit and without stepping.

## Goroutines

Leaks and deadlocks are the most common Go bugs, and `goroutines` is where they show.

| Command | Shows |
|---|---|
| `goroutines -t` | each goroutine with a short stack |
| `goroutines -group user` | goroutines grouped by the user function they stand in |
| `goroutines -with user` | only goroutines started in your code, not the runtime's |

| You see | It usually means |
|---|---|
| hundreds waiting in `chan receive` | the producer died or returned; the consumers leak |
| hundreds in `semacquire` | a lock is contended; one holder is probably stuck |
| one in `select` without `default` | no case can ever be ready, or a channel was closed or never made |
| waiting in `netpoll` or `IO wait` | the other side does not answer; look downstream before blaming Go |
| a number that grows over time | a leak: something starts goroutines that never end |

Without a debugger, `kill -QUIT <pid>` (or `GOTRACEBACK=all`) makes a Go program print the stack of every goroutine and exit; `curl 'localhost:6060/debug/pprof/goroutine?debug=2'` gives the same text without stopping it when pprof is mounted.

### Panics that vanish

A panic without `recover` kills the program and prints all goroutines. A `recover` hides it unless the handler reports it:

```go
defer func() {
	if r := recover(); r != nil {
		log.Printf("recovered: %v\n%s", r, debug.Stack()) // reports the panic and its stack
		// log.Print("recovered")                       // hides what happened
	}
}()
```

Find every `recover` with `rg -n 'recover\(\)' --type go` and check whether each one reports the value and the stack.

## The race detector first, when the bug is intermittent

```bash
go test -race ./...
go run -race ./cmd/server
go build -race -o ./bin/server-race ./cmd/server
```

It instruments every memory access and reports reads and writes from different goroutines without synchronisation, with both stacks:

```text
WARNING: DATA RACE
Read at 0x00c000120010 by goroutine 8:
  main.(*Stats).Total()   stats.go:21
Previous write at 0x00c000120010 by goroutine 7:
  main.(*Stats).Add()     stats.go:15
```

The two lines usually name the bug. Run it before you attach `dlv` whenever the failure comes and goes. It finds only races that actually happen in the run, so drive the failing scenario, and run tests several times (`-count=20`).

## pprof

For slowness, memory and goroutine leaks. Many servers already mount it; if not, add it for the session (and journal it):

```go
import _ "net/http/pprof"

go func() { log.Println(http.ListenAndServe("127.0.0.1:6060", nil)) }()
```

| Question | Command |
|---|---|
| where does CPU go (30 s) | `go tool pprof 'http://127.0.0.1:6060/debug/pprof/profile?seconds=30'` |
| what holds memory | `go tool pprof http://127.0.0.1:6060/debug/pprof/heap` |
| which goroutines exist | `go tool pprof http://127.0.0.1:6060/debug/pprof/goroutine` |
| where goroutines block | `…/debug/pprof/block` (after `runtime.SetBlockProfileRate(1)`) |
| which locks are contended | `…/debug/pprof/mutex` (after `runtime.SetMutexProfileFraction(1)`) |
| a test | `go test -cpuprofile cpu.out -memprofile mem.out ./pkg && go tool pprof cpu.out` |

At the `(pprof)` prompt: `top` for the functions with most own time, `list main.handler` for the annotated source, `traces` for the samples, `web` for a call graph (needs graphviz) or `go tool pprof -http=127.0.0.1:0 …` for the browser view.

**A leak in two snapshots.** Save the goroutine profile twice, half a minute apart (`curl -o g1.pb.gz …/goroutine`, wait, `curl -o g2.pb.gz …`), then `go tool pprof -base g1.pb.gz g2.pb.gz`. What appears only in the second and stays there is the leak.

## `GODEBUG`

| Setting | Prints |
|---|---|
| `GODEBUG=gctrace=1` | one line per garbage collection |
| `GODEBUG=schedtrace=1000` | the scheduler state every second |
| `GODEBUG=schedtrace=1000,scheddetail=1` | the same per goroutine and thread |
| `GODEBUG=allocfreetrace=1` | every allocation and free; very loud, and gone in newer Go releases |
| `GODEBUG=memprofilerate=1` | record every allocation in the heap profile |

These help with pressure on the collector, starving goroutines and allocation patterns.

## Where Go hides errors

| Pattern | What disappears |
|---|---|
| `return err` up to a caller that ignores it | the error, at the top of the chain |
| `defer func() { recover() }()` | the panic; the program goes on with broken state |
| `_, _ = conn.Write(b)` | the write error, on purpose |
| a send on a full channel nobody reads | the sender, which waits forever without a deadlock report while other goroutines run |
| `time.Sleep` in a test | the race; it passes on your machine and fails in CI |
| `go func() { … }()` without a way to report errors | the goroutine's failure |
| a cancelled `ctx` whose `ctx.Err()` is never checked | the cancellation; the work continues |
| `json.Unmarshal` into a struct whose key is missing in the input | the absence: the field stays zero |
| reading a closed channel without `v, ok :=` | the close: zero values keep coming |

## Cleanup

```bash
git diff | grep -nE 'fmt\.Print(ln|f)?\("DEBUG|log\.Print(f|ln)?\("DEBUG|net/http/pprof|SetBlockProfileRate|SetMutexProfileFraction'
pkill -f 'dlv (debug|exec|test|attach|dap)' || true
ss -ltnp 2>/dev/null | grep -E ':(2345|6060)\b'   # must be empty
unset GODEBUG GOTRACEBACK
rm -f g1.pb.gz g2.pb.gz cpu.out mem.out ./bin/server-race
```

Keep the pprof endpoint only if it was there before the session. Revert debug edits from the journal, and stop your `bg_run` jobs.
