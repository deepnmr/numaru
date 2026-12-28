# Native binaries without trustworthy source

For stripped production builds, closed third-party libraries, malware, CTF tasks, firmware, and vendored binaries that do not do what their documentation says. The order of the steps matters: done in another order, the work takes days instead of hours.

`DIR` is the folder of the skill (the parent of `references/`). The byte tool is `node DIR/scripts/bytes.mjs`; it prints JSON.

## First: is it really compiled C, C++, Rust or Go?

Many large "binaries" are a runtime with an application bundle glued on: Bun, Node SEA, Deno compile, pkg, nexe, Electron, Tauri, PyInstaller. For those the high-level source can be recovered with the bundler's own tools, often as plain text, and decompiling the runtime is hours spent on the wrong code.

```bash
file ./target                          # ELF, Mach-O or PE says nothing about bundling
du -h ./target                         # 50 MB or more for a small CLI: suspect a bundle
node DIR/scripts/bytes.mjs identify ./target
```

`identify` searches the bytes for the markers of each bundler (the same list as `strings -n 12 ./target | rg -iE 'bun|node_modules|webpack|esbuild|deno|pkg/lib|electron|pyinstaller|nexe|NODE_SEA_FUSE|tauri'`, without losing short runs) and reports `bundled` with the names it found, or `native`.

- **Any bundler found:** stop here and continue in `bundled-js-binary.md`.
- **Mach-O or ELF, under about 20 MB, nothing found:** continue below.

## The order

| Step | Question | Tool | Time |
|---|---|---|---|
| 1 Triage | what kind of binary is this | file, readelf/otool, nm, checksec, bytes.mjs | minutes |
| 2 Trace | which system and library calls does it make | strace, ltrace, dtruss, app logs | minutes |
| 3 Static | what does the suspicious part do, readably | Ghidra | tens of minutes to hours |
| 4 Dynamic | is the hypothesis from step 3 true at runtime | pwndbg (Linux), lldb (macOS), Frida | |
| 5 Repro | a script that shows the bug every time | pwntools | |
| 6 Fix or report | | | |

Each step feeds the next. Steps 1 and 2 are cheap and tell you where to look inside Ghidra; do not open Ghidra first.

## 1. Triage

| Question | Command |
|---|---|
| format, bits, linking, stripped | `file ./target` |
| ELF header: architecture, entry, type | `readelf -h ./target` |
| macOS: which architectures | `lipo -info ./target` |
| libraries it needs | `readelf -d ./target \| grep NEEDED`, `ldd ./target` (ldd may run the loader; not on untrusted files), macOS `otool -L ./target` |
| imported and exported symbols | `nm -D ./target`, `objdump -T ./target`; macOS `nm -u` (imports) and `nm -gU` (exports) |
| stripped or not | `nm ./target \| head`: empty means stripped |
| hardening: NX, PIE, RELRO, canary, FORTIFY | `checksec --file=./target` or `pwn checksec ./target` |
| strings for orientation | `strings -n 8 ./target \| rg -i 'http\|/api/\|error\|debug\|version' \| head -100` |

### `strings` loses short text

`strings -n N` prints only runs of at least N printable bytes. With `-n 8`, everything shorter between unprintable bytes is dropped without notice: template placeholders like `${x}`, short constants such as `v3` or `null`, short error codes between padding. A template `<INSTRUCTIONS>\n${x}\n</INSTRUCTIONS>` comes out as `<INSTRUCTIONS>\n</INSTRUCTIONS>`, and whoever reads the dump thinks it is empty.

So `strings` is for orientation only. For anything whose exact content matters, read the bytes:

```bash
node DIR/scripts/bytes.mjs find ./target 'NEEDLE'                  # count and offsets
node DIR/scripts/bytes.mjs find ./target 'NEEDLE' --context 200    # the bytes around each hit, escaped
LC_ALL=C grep -aob 'NEEDLE' ./target | head                        # the same offsets without node
```

If you have to stay with `strings`, fall back to `strings -n 1 -t x` and filter afterwards: noisy, but nothing is dropped.

### With source: build with sanitizers first

If the crashing C or C++ program can be rebuilt, reproduce the crash with sanitizers before reading machine code. AddressSanitizer stops at an out-of-bounds access or a use after free and shows where the memory was allocated and freed; UndefinedBehaviorSanitizer reports undefined operations.

```bash
make clean && make CFLAGS='-g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined' \
                   CXXFLAGS='-g -O1 -fno-omit-frame-pointer -fsanitize=address,undefined' \
                   LDFLAGS='-fsanitize=address,undefined'
./target <the failing input>
```

The report often names the cause outright. Without source, go on with tracing.

### Note the triage

```markdown
## Binary triage
- Format: ELF 64-bit, dynamically linked, stripped
- Architecture: x86_64
- Libraries: libc, libssl, libcurl
- Hardening: NX, PIE, partial RELRO, no canary
- Strings worth following: …
- Where to look first: …
```

## 2. Tracing

### Linux

| Goal | Command |
|---|---|
| all system calls of the process and its children | `strace -f -o /tmp/debug-target.strace ./target args` |
| only network or only files | `strace -f -e trace=network ./target`, `strace -f -e trace=file ./target` |
| library calls | `ltrace -f -o /tmp/debug-target.ltrace ./target` |
| only string and memory functions | `ltrace -f -e 'str*+mem*' ./target` |

### macOS

**System Integrity Protection blocks tracing of most binaries.** With SIP on (the default), `dtruss` and `dtrace` attach to nothing in `/usr`, `/bin`, `/sbin` or `/System`, to nothing signed by Apple, and to notarised vendor binaries (Bun, Deno, Docker Desktop and others). `sudo dtruss -f ./target` then runs and reports no events at all; that is SIP working, not a bug. Turning SIP off needs a reboot into recovery and is rarely worth it. An empty `dtruss` means: switch to lldb or to the program's own logging.

Reading a Mach-O needs no debugger and is not blocked:

| Question | Command |
|---|---|
| architectures; one slice alone | `lipo -info ./target`; `lipo -thin arm64 ./target -output /tmp/debug-target-arm64` |
| header and load commands | `otool -h ./target`; `otool -l ./target \| head -100` |
| linked libraries | `otool -L ./target`; on macOS 13 and later `dyld_info ./target` is more detailed |
| quick disassembly | `otool -tv ./target \| head -200`; `otool -tV` resolves branch targets to symbols |
| imports and exports | `nm -u ./target`, `nm -gU ./target` (Apple's nm ignores GNU's `-D`) |
| leftover debug information | `symbols -fullSourcePath -onlyWithDebugInfo ./target` |
| signature and entitlements | `codesign -dv --entitlements :- ./target 2>&1`; entitlements live in the signature, not in `otool` output |
| Gatekeeper's verdict | `spctl --assess --type execute -vv ./target` |
| the certificate chain | `d=$(mktemp -d); codesign -dvv --extract-certificates="$d/cert" ./target; ls "$d"` (a temporary folder, so no files named `-0`, `-1` land in the working folder; journal it) |
| strings of one section only | `otool -s __TEXT __cstring ./target`, `otool -s __TEXT __const ./target` |

**On macOS debug with lldb.** gdb needs a self-signed code-signing certificate there and is unreliable on arm64 even then. lldb comes with the Command Line Tools and needs no setup.

| Goal | lldb command |
|---|---|
| arguments | `settings set target.run-args one two` |
| breakpoints by name, address, pattern | `breakpoint set --name decode`, `breakpoint set --address 0x1000034c0`, `breakpoint set --func-regex 'decode'` |
| run, backtrace, locals | `run`, `bt`, `frame variable` |
| registers; 16 words from the stack | `register read`; `memory read --size 8 --format x --count 16 $sp` |
| disassembly of the current function | `disassemble --frame` |
| modules; who owns an address | `image list`; `image lookup --address 0x1000034c0` |
| attach | `process attach --pid 12345`, `process attach --name target` |
| sections, symbol table | `image dump sections ./target`, `image dump symtab ./target` |

lldb reads lines, so it runs in a `bg_run` job with commands through `bg_input`.

### Watchpoints: stop at the corruption, not at the crash

When a value is already wrong when the program crashes, watch its address and stop at the instruction that writes it. Take the address of the field or buffer that steps 3 and 4 made suspicious, run from its allocation or initialisation, and look at the backtrace and the writer when it stops.

| Debugger | Command |
|---|---|
| lldb, writes | `watchpoint set expression -- <address>` |
| gdb or pwndbg, writes | `watch *(<type> *)<address>` |
| gdb or pwndbg, reads, when a read is the first visible symptom | `rwatch *(<type> *)<address>` |

There are only a few hardware watchpoint slots (four on x86-64): delete wide watchpoints before adding more.

### Intercepting functions with `DYLD_INSERT_LIBRARIES`

The macOS counterpart of `LD_PRELOAD`: build a small dylib that replaces the functions in question and load it first.

```bash
DYLD_INSERT_LIBRARIES=/tmp/debug-shim.dylib DYLD_FORCE_FLAT_NAMESPACE=1 ./target
```

It works for unrestricted programs. If the shim does nothing, find out which of three blocks applies:

| Block | Why | Check |
|---|---|---|
| restricted process | a `__RESTRICT,__restrict` section, setuid or setgid, or a platform binary: dyld removes every `DYLD_*` variable before start | `otool -l ./target \| grep -A2 __RESTRICT` |
| hardened runtime with library validation | the variable is honoured, but only libraries signed by Apple or the same team are loaded | `codesign -d --verbose=4 ./target 2>&1 \| grep -iE 'flags=\|CodeDirectory'` shows `runtime`; `codesign -d --entitlements :- ./target 2>&1 \| grep disable-library-validation` is empty; `log show --last 5m --predicate 'eventMessage CONTAINS "library validation failed"'` |
| translocation by Gatekeeper | the program runs from another path, so relative paths in the variable resolve elsewhere | always give an absolute path |

### The program's own logging always works

When attaching is blocked, turn up the program's logging; SIP does not stop that.

```bash
APP_DEBUG=1 APP_LOG_LEVEL=debug APP_LOG_FILE=/tmp/debug-target.log ./target   # guess the usual names; check --help and the strings first
NSDebugEnabled=YES ./target                                                    # Cocoa
OS_ACTIVITY_MODE=debug ./target                                                # os_log
log stream --level debug --predicate 'process == "target"'                     # live
log show --last 1h --info --debug --predicate 'process == "target"'            # afterwards
```

Combine these logs with the static picture when the real traffic cannot be captured. State in the answer which conclusions rest on logs and which on reading.

### Decrypted network traffic on macOS

Every step changes the machine's state, so each one goes into the journal before it is done, and the cleanup restores it.

1. **Find the network service in use.** Never assume `Wi-Fi`; machines route through Ethernet, USB tethering or a VPN.

   ```bash
   iface=$(route -n get default 2>/dev/null | awk '/interface:/ {print $2}')
   service=$(networksetup -listallhardwareports | awk -v want="$iface" '/^Hardware Port:/ {sub(/^Hardware Port: /, ""); port=$0} /^Device:/ && $2 == want {print port}')
   [ -n "$service" ] && echo "service: $service" || { networksetup -listallnetworkservices; echo 'choose a service by hand' >&2; }
   ```

2. **Write down the current proxy settings** of that service in the journal: `networksetup -getwebproxy "$service"` and `networksetup -getsecurewebproxy "$service"`.
3. **Start mitmproxy** in a `bg_run` job: `mitmproxy --listen-host 127.0.0.1 --listen-port 8888` (or `mitmdump` without a screen). Its CA lives in `~/.mitmproxy/`.
4. **Trust the CA** only when the program ignores `HTTPS_PROXY` and `SSL_CERT_FILE`, as URLSession-based programs do, and only with the user's consent: `sudo security add-trusted-cert -d -r trustRoot -k /Library/Keychains/System.keychain ~/.mitmproxy/mitmproxy-ca-cert.pem`.
5. **Route the program**, environment first:
   - programs that read the environment (most CLIs): `HTTPS_PROXY=http://127.0.0.1:8888 SSL_CERT_FILE=$HOME/.mitmproxy/mitmproxy-ca-cert.pem ./target`
   - programs that follow the system settings (most GUI programs, Bun, some CLIs): `networksetup -setwebproxy "$service" 127.0.0.1 8888` and `networksetup -setsecurewebproxy "$service" 127.0.0.1 8888`
6. **Restore** right after the capture: `networksetup -setwebproxystate "$service" off`, `networksetup -setsecurewebproxystate "$service" off` (or the settings from step 2 if a proxy was on before), `sudo security delete-certificate -c mitmproxy /Library/Keychains/System.keychain`, and stop mitmproxy.

Forgetting step 6 leaves all later traffic of the machine routed through a dead proxy and open to interception.

### What the traces suggest

| You see | Hypothesis |
|---|---|
| `open("/etc/…-config")` or a file you did not expect | it reads configuration you did not know; follow what it does with it |
| `connect(…:443)` to an outside address | it calls home or needs a service |
| `getenv("FOO")` returning NULL | it expects a variable that is not set |
| `poll` or `epoll_wait` over and over without progress | it waits for I/O; look at the other side |
| a `SIGSEGV` caught by a handler | homemade crash recovery that hides the real fault |
| `dlopen("libfoo.so.42")` | plugins loaded at runtime; check the search path |

## 3. Static analysis with Ghidra

Once triage and traces point to one function or region ("the check fails somewhere after this string is used", "the crypto looks wrong"), open Ghidra on the binary. Its decompiler turns machine code into C that can be read. Stay in the decompiler view; drop to the listing only where it gives up. Ghidra's import, analysis and decompile workflow has traps of its own: if this skill has a Ghidra reference, read it first. Keep a scratch project per session (for example `~/ghidra-projects/debug-<date>`) and journal it.

Ghidra reads the bytes; Frida watches them run. When the decompiled code leaves a question open (which argument really arrives, which branch is taken), hook the function with Frida and print the arguments in the running process.

## 4. Confirm at runtime with pwndbg

A hypothesis from step 3 ("the check at 0x401234 fails") is confirmed only by stopping there. Use pwndbg on Linux: gdb with registers, stack, disassembly and code always shown.

```text
$ gdb ./target                        # pwndbg loads with gdb when it is installed
pwndbg> break *0x401234
pwndbg> run one two
pwndbg> context                       # registers, stack, disassembly, source in one view
pwndbg> telescope $rdi                # follow the pointers at rdi
pwndbg> x/20xw $rsp                   # the stack as raw words
pwndbg> ni                            # next instruction (si steps into calls)
```

With PIE, the address from Ghidra is relative to its image base: break with `breakrva 0x1234` or `piebase` in pwndbg, or rebase the Ghidra project to the address the process uses.

## 5. A repro script with pwntools

With a concrete input that triggers the bug, lock it in a script. For a binary this is the failing test.

```python
from pwn import ELF, context, process

context.binary = ELF("./target", checksec=False)
io = process("./target")
io.sendlineafter(b"> ", b"<the input that triggers the bug>")
out = io.recvall(timeout=3)
assert b"<output of the fixed program>" in out, f"still broken: {out!r}"
```

It fails now and must pass after the fix. For a crash, assert on the opposite: the crash text must not appear and the exit code must be 0 (`io.poll()`).

## 6. Fixing what you cannot recompile

In this order:

1. **In the source**, when the source exists and is yours: fix it there, rebuild, and use the normal failing-test path.
2. **A binary patch**, for one byte or one inverted branch. Find the file offset of the virtual address (Ghidra shows both; with ELF, `readelf -lW` gives the segment mapping). Save the original bytes in the journal first, `xxd -s $((0x1234)) -l 2 ./target`, then patch a copy: `cp ./target ./target.patched && printf '\x90\x90' | dd of=./target.patched bs=1 seek=$((0x1234)) conv=notrunc`.
3. **A shim**: a library loaded with `LD_PRELOAD` (Linux) or `DYLD_INSERT_LIBRARIES` (macOS) that replaces the faulty function.
4. **A report upstream**, for a third-party binary when none of the above is possible: the triage summary, the pwntools script, the decompiled faulty function, the hypothesis about the cause, and a sketch of the fix in C or pseudocode.

## Where native code hides errors

| Pattern | What disappears |
|---|---|
| return values of `read`, `write`, `malloc` and friends never checked | the failure; work continues on garbage |
| a signal handler that swallows `SIGSEGV` | the crash, turned into a vague "it did not work" |
| `setjmp`/`longjmp` across cleanup code | the cleanup; resources leak |
| `errno` or `GetLastError()` never read | the error, which was reported but not asked for |
| `assert` compiled out in release | the broken precondition, which now corrupts state |
| reads through a pointer after `free` | nothing at first: the data looks valid until it is reused |

## Cleanup

Go through the journal; for each entry:

| Left behind | Remove or restore |
|---|---|
| debugger sessions | `bg_kill` your jobs; `pkill -f '^(gdb\|lldb) '` only for processes you started |
| a patched binary | delete the `.patched` copy; if the original was patched, write back the journaled bytes with `dd … conv=notrunc` and compare with `cmp` against a fresh copy or its checksum |
| core dumps | `rm -f ./core ./core.*` for the ones this session made |
| traces and logs | `rm -f /tmp/debug-target.*` |
| Ghidra scratch project | delete it only if the journal says it was made for this session |
| shim libraries | `rm -f /tmp/debug-shim.dylib` and any `LD_PRELOAD` you exported |
| strings and byte dumps | delete them; they can be large and hold secrets |
| macOS proxy | restore with the `$service` from the journal, never a hard-coded `Wi-Fi`; turn both proxies off or back to the saved values |
| mitmproxy and its CA | stop the job; `sudo security delete-certificate -c mitmproxy /Library/Keychains/System.keychain` if you trusted it |
| DNS | `scutil --dns \| head -20` should show the usual resolvers again |
