# Bundled applications: Bun, Node SEA, Deno compile, pkg, nexe, Electron, Tauri, PyInstaller

More and more "binaries" are not compiled C at all but a runtime with an application bundle attached. The bundle sits in the file as plain text or in a format that a known tool can unpack. Working through `native-binary.md` (Ghidra, pwndbg, hex) on such a file means decompiling a runtime nobody asked about while the program's own logic lies readable a few megabytes further on. Triage and tracing are the same as for native code; the static part is entirely different.

`DIR` is the folder of the skill (the parent of `references/`). The byte tool is `node DIR/scripts/bytes.mjs`; every command prints JSON.

## When this file applies

`file ./target` reports an ordinary Mach-O, ELF or PE, and one of these holds:

- the file is far too large for what it does (50 MB or more for a small CLI);
- `node DIR/scripts/bytes.mjs identify ./target` reports `bundled`;
- its flags or help text betray a JavaScript runtime (`--inspect`, `--unhandled-rejections`, npm-style help);
- the vendor says it is built with Bun, pkg, nexe, Deno compile, PyInstaller, Electron or Tauri;
- a known archive signature appears in it (`ESZIP_V2`, an asar header, `MEI` cookies of PyInstaller).

## The order

| Step | What | With |
|---|---|---|
| 1 | which bundler | `bytes.mjs identify` |
| 2 | where the bundle starts | `bytes.mjs find`, `otool`/`readelf` for sections |
| 3 | unpack it to disk | the bundler's tool, or `bytes.mjs carve` / `asar` |
| 4 | read it as source | `rg`, `read`, `bytes.mjs template` / `body` |
| 5 | confirm at runtime | the runtime's inspector, verbose fetch, logs |
| 6 | fix or report | |

Step 3 is what makes the rest easy: once the source is a file on disk, the work is ordinary code reading.

## 1. Which bundler

`node DIR/scripts/bytes.mjs identify ./target` searches the raw bytes (nothing is dropped as with `strings`) for these markers and returns the first offset of each one it finds:

| Marker | Bundler | What is inside |
|---|---|---|
| `// @bun`, `@oven/bun-`, `bun-lockfile-format-v`, `#!/usr/bin/env bun` | Bun (`bun build --compile`) | one large plain-text JavaScript bundle |
| `NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1` | Node single executable application (every node binary contains the name `NODE_SEA_BLOB` and the fuse with `:0`; only `:1` means a blob was injected) | plain JavaScript; or V8 code cache (`useCodeCache: true`) or a startup snapshot (`useSnapshot: true`), which are not text |
| `pkg/prelude`, `pkg/lib/bootstrap.js`, `PAYLOAD_POSITION` | pkg (vercel/pkg) | plain text, or V8 cached data |
| `ESZIP_V2`, `denort`, `deno_runtime` | `deno compile` | TypeScript and JavaScript in an eszip archive; readable, but the archive must be walked |
| `app.asar`, `Squirrel.Mac`, `ELECTRON_RUN_AS_NODE` | Electron | an asar archive (a JSON index plus files); plain JavaScript once unpacked |
| `_MEIPASS`, `PyInstaller`, `MEI\x0c\x0b\x0a\x0b\x0e` (the archive cookie), `pyi-runtime-tmpdir` | PyInstaller | compressed `.pyc` bytecode; needs unpacking and a decompiler |
| `<nexe~~sentinel>`, `nexe_compile` | nexe | plain JavaScript appended to a node binary |
| `tauri::`, `__TAURI_`, `wry::` | Tauri | two parts: the web front end is recoverable here; the Rust core is native code for `native-binary.md` |

When two match (Tauri with Bun, Electron with a bundler inside), the outer shell is the first and the format of the code inside is the second. For Tauri plan on both files: this one for the UI, `native-binary.md` for the commands written in Rust.

**Bun program or Bun itself.** The `bun` executable carries the Bun markers too. `bun build --compile` appends the program after the runtime and ends it with the trailer `\n---- Bun! ----\n`, which the runtime holds once as a constant; a second copy means a compiled program, and `identify` then reports `"bunProgram": true`.

**Text or not.** Reliably plain text are Bun, nexe, Electron's asar, and pkg without bytecode. Node SEA with code cache or snapshot, PyInstaller and Deno's eszip need tools. Confirm the bundler before you expect to find readable code.

## 2. Where the bundle starts

**Bun.** The JavaScript is embedded as text near the end of the file, after the runtime: each module starts with the banner `// @bun` and the module's path as a comment, and ends at a zero byte followed by its `/$bunfs/root/…` name. The runtime has `// @bun` constants of its own much earlier, so take the last ones: `bytes.mjs find ./target '// @bun' --limit 50` and look at the highest offsets, or `find ./target '/$bunfs/root/'` for the module names.

**Node SEA.** The blob is a resource called `NODE_SEA_BLOB`: a PE resource, a section in the `NODE_SEA` segment of a Mach-O, or an ELF note. The fuse string ends in `:1` once a blob was injected; `:0` is a plain copy of node without one.

```bash
node DIR/scripts/bytes.mjs find ./target 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2:1' --limit 1
otool -l ./target | grep -A4 NODE_SEA          # Mach-O: offset and size of the section
readelf -nW ./target | grep -B1 -A2 NODE_SEA   # ELF: the note
```

The blob format is documented, but walking it by hand is work. Carve the section bytes at the offset and size shown, or read it with the `node:sea` API from a debug build of the same program. Plain text is in it only when the blob was built without `useCodeCache` and `useSnapshot`. `node --build-sea` and `node --experimental-sea-config` create blobs; neither reads an existing one.

**Deno.** `find ./target ESZIP_V2` gives the start of the archive, `find ./target denort` confirms the runtime. Walk the carved archive with the `eszip` Rust crate or its JavaScript port `@deno/eszip`. As of April 2026 no stable Deno command lists the contents of a compiled program; `deno info` reads source files only.

**pkg.** `find ./target PAYLOAD_POSITION --context 40` shows the `PAYLOAD_POSITION` value, the offset of the payload; `find ./target pkg/prelude` confirms pkg. Carve from that offset, or use one of the community pkg unpackers.

**Electron.** Usually `app.asar` is a separate file, on macOS in `MyApp.app/Contents/Resources/`. Unpack it with `npx @electron/asar extract app.asar /tmp/debug-asar/`. When the archive is embedded in the executable, do not search for four arbitrary bytes: the asar header is a Pickle with a size word and a JSON index, and short byte patterns occur everywhere in a binary. `node DIR/scripts/bytes.mjs asar ./target --out /tmp/debug-app.asar` looks for `{"files":`, checks that the 16 bytes before it are a consistent Pickle header, parses the JSON index, and writes only an archive that passes; unpack that with `@electron/asar`.

**PyInstaller.** Unpack without running it:

```bash
python3 pyinstxtractor.py ./target            # writes ./target_extracted/ with .pyc files
decompyle3 target_extracted/main.pyc          # Python 3.7 to 3.8; pycdc for newer bytecode
uncompyle6 target_extracted/main.pyc          # Python 3.6 and older
```

If pyinstxtractor cannot read the archive, PyInstaller's own `pyi-archive_viewer ./target` can. Do not run the program to catch its files in `/tmp/_MEI*`: that runs code you do not trust and catches only what is there between unpacking and clean-up.

Fetch pyinstxtractor and the decompilers into a scratch folder or a uv one-shot, never into the system Python.

## 3. Unpack to disk; do not read from dumps

The worst mistake with bundled code is reading it from `strings` or `xxd` output. Text gets lost (see the traps below).

**Bun, nexe and other single-string bundles:**

```bash
node DIR/scripts/bytes.mjs carve ./target --out /tmp/debug-bundle.js
```

For a compiled Bun program `carve` takes the last `// @bun` before the trailer and ends at the next zero byte: that is the main module. Otherwise it starts at the earliest of `// @bun`, `"use strict"`, `'use strict'` and `#!/usr/bin/env` (or at `--from <offset>`), ends before the first run of 1024 zero bytes after it (or at `--until <offset>`). It reports start, end, size and the last 200 bytes. Other modules of a Bun program: `--from` at their `// @bun` offset with `--until` at the zero byte after them. The end is a guess. Look at the reported tail: it must end like JavaScript (closing braces, a source map comment), not in binary noise. If no marker is found it says so; then the file may not be such a bundle, or the markers were stripped, and `find` with a string you know from the program's output is the next try.

**PyInstaller:** pyinstxtractor and a decompiler, as above. **Electron:** `@electron/asar extract`. **Deno:** the eszip crate or port on the archive carved at the `ESZIP_V2` offset.

## 4. Read it as source

With the source on disk, treat it as a codebase:

```bash
rg -n '^(async )?function \w+|^const \w+ = (async )?(function|\()' /tmp/debug-bundle.js | head
rg -n 'reasoning_effort|api_key|/v1/messages' /tmp/debug-bundle.js
rg -o 'var \w{1,3}="[^"]{3,}"' /tmp/debug-bundle.js | head -50     # minified names bound to constants
```

Minified code puts long templates and functions on one line, so `rg` finds the place and the byte tool cuts out the whole construct:

| Goal | Command |
|---|---|
| a whole template literal from its opening backtick | `node DIR/scripts/bytes.mjs template /tmp/debug-bundle.js --at <offset of the backtick>` |
| a whole function from its `function` keyword or the `(` of an arrow | `node DIR/scripts/bytes.mjs body /tmp/debug-bundle.js --at <offset>` |

`template` follows `${…}` to any depth, including strings and templates nested in it, so the end is the real closing backtick. `body` balances the parameter list first and only then the body. Counting braces from the start is wrong for `function f({ a, b, ...rest })`, where the first `{` belongs to the parameters. Neither recognises regular expression literals; a regex containing a quote or a backtick can mislead them, and the reported `text` shows when that happened. Offsets come from `rg -b` (or `bytes.mjs find`) to get offsets.

## 5. Confirm at runtime

A compiled Bun program can rarely be stepped like `node --inspect`. What works:

**Bun.** `--inspect[=host:port[/prefix]]` works on the compiled program too; when no flag can be passed, `BUN_INSPECT` takes the same value without the dashes.

```bash
./target --inspect                          # ws://localhost:6499/<prefix>; open it in https://debug.bun.sh
./target --inspect=127.0.0.1:9229/dbg
BUN_INSPECT=127.0.0.1:9229/dbg ./target
```

The most useful evidence from a Bun program is its HTTP traffic, and Bun prints it without a debugger:

```bash
BUN_CONFIG_VERBOSE_FETCH=curl ./target …    # each fetch() and node:http request as a curl command with headers and body
BUN_CONFIG_VERBOSE_FETCH=true ./target …    # request and response without the curl form
```

These print headers, including authorisation. Keep the output out of the answer and delete it at cleanup.

**Node SEA, pkg, nexe.** They are real Node, so `--inspect` usually works (`./target --inspect`, then a CDP client or `chrome://inspect`); `node.md` has the attach details. A SEA may disable `NODE_OPTIONS`, so pass the flag directly.

**Electron.** `MyApp.app/Contents/MacOS/MyApp --inspect=9229 --remote-debugging-port=9223`: the main process on the inspector port, the renderers through `chrome://inspect` or CDP on 9223. Packaged apps can switch these fuses off; then nothing listens.

**When the real call cannot be made** (credentials, network, paid quota): build the evidence from what can run (the verbose fetch log up to the request, a local fake endpoint that records the request) and say clearly in the answer which conclusions rest on reading and which on observed runs.

## Traps

**T1. `strings` drops short interpolations.** `strings` prints runs of at least N printable bytes (4 by default, 8 in many guides). With `-n 8`, `${x}`, `${i}` or `${R}` between line breaks disappear without notice: `<INSTRUCTIONS>\n${x}\n</INSTRUCTIONS>` comes out as `<INSTRUCTIONS>\n</INSTRUCTIONS>`, and the template looks empty. Keep `strings` for step 1 only; take every extracted text from the bytes (`bytes.mjs find --context`, `carve`, `template`). `strings -n 1 -t x` keeps everything but drowns it in noise.

**T2. An old cached binary.** Installers often check a version and skip the download when a binary is cached. If the user reports behaviour you do not find in the source, compare versions first: `./target --version` against the vendor's version file or installer (read the install script to find where it looks), and install again before you conclude anything.

**T3. Case-insensitive file systems.** Saving minified functions as `cVR.txt` and `CVR.txt` on APFS or NTFS writes one file twice; the first is silently gone. Put a distinguishing part in the name (`fn-cVR-lower.txt`, `fn-CVR-upper.txt`, or the offset: `fn-1834201.txt`).

**T4. Bun's runtime is most of the file.** A 70 MB Bun program is roughly 50 MB of Bun and 20 MB of application. Bun's package resolution data brings thousands of package names (tree-sitter grammars, react-native packages) that the program never uses. Filter them out when asking what the program does: `strings -n 8 ./target | rg -v 'node_modules|@oven/bun|package-lock|tree-sitter|ffmpeg-installer' | head`.

**T5. No source maps.** Production bundles rarely ship them; names are `T`, `R`, `a`. Treat the code as obfuscated: find what a name means from its assignment (`var T="real-name"`) and resolve interpolations by hand.

**T6. The unpacked code belongs to its vendor.** Use it to understand behaviour. Never commit it, never quote it in public issues, and delete it at cleanup.

## Where bundles hide behaviour

| Pattern | Why it misleads |
|---|---|
| dead code left by tree-shaking that failed | you read code that never runs; confirm with a runtime trace |
| `process.env.X` replaced at build time | setting the variable at runtime changes nothing; the value is in the bundle |
| `import.meta.url` gives `bun://…` or a virtual path | paths relative to the module break silently |
| workers started from a second bundle inside the first | they carry their own copies of dependencies; search both |
| minified names that differ only in case in one module | `cVR` and `CVR` are easy to mix up when reading fast |

## Cleanup

| Left behind | Remove |
|---|---|
| unpacked bundles and archives | `rm -rf /tmp/debug-bundle*.js /tmp/debug-app.asar /tmp/debug-asar/ ./target_extracted/` |
| string and byte dumps | `rm -f /tmp/debug-*-strings*.txt` |
| helper scripts and downloaded unpackers | the scratch folder from the journal |
| verbose fetch logs | delete; they contain headers and possibly keys |
| inspector processes | `bg_kill` your jobs; the ports from the journal must be free |

Check the journal for any other folder you unpacked into, and remove it only after confirming that nothing of the user's is in it.

## Back to native code

If the bundle turns out to be compiled to V8 cached data or a snapshot (pkg with bytecode, Node SEA with `useCodeCache` or `useSnapshot`), or to bytecode that no decompiler handles, readable source cannot be recovered this way. Go to `native-binary.md` and work on the runtime with Ghidra and tracing. This file helps only while the high-level source can come back as text.
