# Node.js, tsx, ts-node, Bun, Deno

For Node 18 and later and the TypeScript runners on top of it, Bun and Deno: how each one starts under an inspector, how to attach from a script, the `node inspect` CLI, and the one source-map failure with tsx that wastes days because nothing reports it.

## Before you attach

```bash
node --version; head -40 package.json
for bin in tsx ts-node vitest jest; do [ -x node_modules/.bin/$bin ] && echo "local: $bin"; done
command -v bun && bun --version; command -v deno && deno --version
grep -nE '"(sourceMap|inlineSourceMap|inlineSources)"' tsconfig.json 2>/dev/null
grep -l 'sourceMappingURL' dist/*.js 2>/dev/null | head -3
ss -ltnp 2>/dev/null | grep -E ':(9229|9230|6499)\b'   # or: lsof -iTCP -sTCP:LISTEN -nP | grep -E '9229|9230|6499'
```

Look at the `start`, `dev` and `test` scripts in package.json: the runner named there is the one that executes, and its flags decide whether an inspector can attach.

## tsx and `node inspect`: breakpoints by line that never fire

tsx compiles every `.ts` file when it is loaded and attaches an inline source map. The inspector lists the module under its `.ts` name, so `scripts` shows it. But the `node inspect` command line does not map line numbers through those source maps reliably: `sb('session.ts', 285)` is accepted, shows up in `breakpoints` as pending, and does not stop, not even after the module has loaded. Nothing tells you. Assume it did not work until a breakpoint has actually stopped once.

What works:

| Way | When | Cost |
|---|---|---|
| a `debugger;` statement at the line | you may edit the source and must stay on the CLI | an edit to journal and revert |
| Chrome DevTools at `chrome://inspect` | a GUI is acceptable | not for a user who asked for the CLI |
| debug the built JavaScript in `dist/` | the build emits working source maps | a rebuild after each change |
| set the breakpoint by function: `sb(fn)` after the module loaded, or a CDP client with `Debugger.setBreakpointByUrl` and a `urlRegex` | no edit allowed | you must find the generated line |

The `debugger;` statement is the safe default. Write it in the journal and take it out at cleanup.

## Starting under an inspector

| Runtime | Command | Notes |
|---|---|---|
| Node | `node --inspect-brk=9229 dist/index.js` | stops before the first line |
| Node | `node --inspect=9229 dist/index.js` | runs at once; pair with `debugger;` |
| Node 20.15+ / 22.2+ | `node --inspect-wait=9229 dist/index.js` | waits for a client, then runs without stopping |
| Node, any | add `--enable-source-maps` | stack traces in TypeScript lines |
| tsx | `node --inspect-brk=9229 --import tsx src/index.ts` | the explicit form; `--inspect` works the same |
| tsx | `NODE_OPTIONS='--inspect-brk=9229' npx tsx src/index.ts` | when tsx must be the command |
| tsx watch | do not | every reload restarts the inspector; debug without `watch` |
| ts-node (CommonJS) | `node --inspect-brk -r ts-node/register src/index.ts` | |
| ts-node (ESM) | `node --inspect --loader ts-node/esm src/index.ts` | the ESM loader is fragile; tsx is the sturdier choice |
| Bun | `bun --inspect src/index.ts`, `--inspect-brk`, `--inspect-wait` | prints a `debug.bun.sh` link; default port 6499 |
| Bun tests | `bun test --inspect-brk` | |
| Deno | `deno run --inspect-brk -A src/main.ts`; tests: `deno test --inspect-brk --filter auth` | V8 inspector, TypeScript lines map correctly |
| Vitest | `vitest --inspect-brk --no-file-parallelism` (add `--browser` for browser mode) | without one worker the listening process is not the one that runs the test |

**Bun speaks the WebKit inspector protocol, not V8's.** `chrome://inspect`, `node inspect` and CDP clients cannot talk to it. Use the `debug.bun.sh` page it prints, or Bun's VS Code extension (its own docs call it unreliable).

Deno is the least trouble for TypeScript: its inspector is V8's and its source maps need no workaround.

## Attaching from a script (CDP)

An inspector port also answers HTTP: `/json/list` names the targets, `/json/version` carries `webSocketDebuggerUrl`. That WebSocket speaks the Chrome DevTools Protocol, which returns structured results. Prefer it to scraping `node inspect` text.

```bash
curl -s http://127.0.0.1:9229/json/list
```

`chrome-remote-interface` is the usual npm client; inside a Playwright session call `await context.newCDPSession(page)` and `session.send(...)`. With Node 22 or later no package is needed, because `WebSocket` is built in:

```js
// node cdp-probe.mjs <port> <expression>: evaluate once in the paused or running target
const [port = "9229", expression = "process.pid"] = process.argv.slice(2);
const [target] = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
const ws = new WebSocket(target.webSocketDebuggerUrl);
let id = 0;
const call = (method, params = {}) => new Promise((done) => {
  const mine = ++id;
  ws.addEventListener("message", function on(event) {
    const reply = JSON.parse(event.data);
    if (reply.id === mine) { ws.removeEventListener("message", on); done(reply); }
  });
  ws.send(JSON.stringify({ id: mine, method, params }));
});
await new Promise((open) => ws.addEventListener("open", open, { once: true }));
await call("Runtime.enable");
console.log(JSON.stringify((await call("Runtime.evaluate", { expression, returnByValue: true })).result));
ws.close();
```

While paused, evaluate in a frame with `Debugger.evaluateOnCallFrame` (enable `Debugger` first and take the `callFrameId` from the `Debugger.paused` event). Keep such a probe outside the repository, or journal it. None of this works on Bun.

## The `node inspect` CLI

`node inspect 127.0.0.1:9229` attaches to a process started with `--inspect`; `node inspect script.js` starts one. It reads lines, so it runs in a `bg_run` job and takes commands through `bg_input`.

| Command | Does |
|---|---|
| `c`, `n`, `s`, `o` | continue, step over, step into, step out |
| `pause` | stop a running program |
| `bt` | backtrace |
| `scripts` | modules V8 has loaded, including tsx's `.ts` files |
| `sb(12)`, `sb('file.js', 12)`, `sb(fn)` | breakpoint by line here, by file and line (unreliable with tsx), by function |
| `cb('file.js', 12)` | clear one |
| `breakpoints` | the list; pending entries are listed even when they will never stop |
| `watch('expr')`, `watchers` | watch an expression on every stop; show them |
| `exec('expr')` | evaluate in the paused frame |
| `repl` | a console in the paused frame; Ctrl-C leaves it |
| `restart`, `kill` | restart or end the program |

`exec` decides most hypotheses in one line. Questions worth asking at a stop:

| About | Expression |
|---|---|
| a conversation of an agent or LLM client | `state.messages.length`, `state.messages.map(m => m.role)`, `JSON.stringify(state.messages.at(-1)).slice(0, 500)` |
| a hidden failure in the last message | `state.messages.at(-1).stopReason`, `state.messages.at(-1).errorMessage` |
| whether a call really happened | `JSON.stringify(state.usage)`: missing or all zeros means it did not |
| which endpoint and model | `state.model.baseUrl`, `state.model.id`: a hard-coded value beats the env var you set |
| configuration as the process sees it | `process.env.NAME`, `Object.keys(process.env).filter(k => k.startsWith("ANTHROPIC"))` |
| timing | `Date.now() - startedAt`, the size of a set of pending promises |
| an HTTP exchange | `res.statusCode`, `res.headersSent`, `JSON.stringify(req.body).length` |
| the process itself | `process.version`, `process.cwd()`, `process.argv`, `process.execArgv` |

Names like `state` stand for whatever object the paused frame holds; find it with `exec('Object.keys(this)')` or in the frame's scope.

## Success that is not

When an answer is too fast or too empty, look for these:

| You see | It usually means |
|---|---|
| status 200 with empty content | an error was caught and turned into an empty answer |
| a model call that answered in under a second | no real request was made; something returned early |
| `usage.totalTokens === 0` or no usage | the SDK returned a stub |
| `stopReason: "error"` with empty content | the SDK wrapped a failure into a normal message |
| an unhandled rejection without a log line | a missing `await`, or `.catch(() => {})` |
| `try { await x(); } catch {}` | the error is gone without a trace |
| `void promise()` | a deliberate opt-out of error handling; often the bug |
| a callback that never runs | the failure happened before the callback was registered |
| `res.json()` called twice in a handler | some Express versions drop the second write silently |

Make the one you found loud for the session with `console.error('[DEBUG]', …)`, journal it, remove it at cleanup.

## Processes during a session

Run the program under its inspector in one `bg_run` job and the debugger client in another; read each with `bg_output` without blocking. When a client insists on a terminal, use tmux sessions with fixed names (`debug-server`, `debug-client`), read them with `tmux capture-pane -p -t debug-server -S -50`, and journal the names.

## When to suggest DevTools

Respect a user who wants the command line. You may suggest the GUI once, in one sentence, when the source-map failure keeps blocking a fix that is urgent, when many values must be watched at the same time, or when stepping through async code across many awaits stops making sense on the CLI. Say it as an option: you can go on with `debugger;` statements, and `chrome://inspect` would make each round faster; the user decides.

## Cleanup

```bash
git diff | grep -nE 'debugger;|\[DEBUG\]|console\.(log|error)\(.*DEBUG'   # nothing that is not part of the fix
kill <the pids from the journal>   # pkill -f -- '--inspect' only when nothing of the user's runs under an inspector
ss -ltnp 2>/dev/null | grep -E ':(9229|9230|6499)\b'                        # must be empty
```

Stop your `bg_run` jobs with `bg_kill`, kill the tmux sessions you journaled, delete probe scripts, and revert debug edits line by line from the journal.
