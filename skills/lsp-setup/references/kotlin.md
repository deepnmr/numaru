# Kotlin

| | |
|---|---|
| Entry in `codetools.servers` | `kotlin` (not a default of numaru: the user adds it) |
| Program | `kotlin-lsp` |
| Endings | `.kt .kts` |

## Install

The server is JetBrains' own Kotlin LSP from https://github.com/Kotlin/kotlin-lsp. It is still a pre-release. There is no package to install: take a build from the releases page, unpack it and put its `kotlin-lsp` launcher on PATH. A JDK must be present to run it.

| OS | Steps |
|---|---|
| macOS | Unpack the archive, then link the launcher: `ln -s /path/to/kotlin-lsp/kotlin-lsp.sh /usr/local/bin/kotlin-lsp` |
| Linux | The same: unpack, then copy or link `kotlin-lsp` into a folder on PATH |
| Windows | Unpack and add the folder that holds `kotlin-lsp.bat` to PATH; it is then called as `kotlin-lsp` |

All of these put files outside the project, so do them only when the user agrees. If the folder was not on PATH when numaru started, restart numaru with it on PATH, or give the absolute path of the launcher as `command`.

```bash
command -v kotlin-lsp
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file). Kotlin is slow to start, so the timings go up as well:

```json
{ "codetools": {
  "timeoutMs": 60000, "diagnosticsWaitMs": 10000,
  "servers": {
    "kotlin": { "command": "kotlin-lsp", "args": ["--stdio"], "extensions": [".kt", ".kts"] }
  }
} }
```

`node DIR/scripts/detect.mjs --snippet` prints the same block. The classpath comes from the Gradle or Maven build, so that build must import cleanly. No `initialization` is needed.

When the server finds no Java runtime, it needs `JAVA_HOME`. numaru does not pass that variable through. On macOS and Linux, start the server through `env`:

```json
"kotlin": { "command": "env", "args": ["JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home", "kotlin-lsp", "--stdio"], "extensions": [".kt", ".kts"] }
```

On Windows, write a small wrapper script that sets `JAVA_HOME` and calls `kotlin-lsp`, and give that script as `command`. Without `--stdio` the server does not talk over standard input and output, and numaru waits until the time is up.

## Other servers

| Program | When | Install |
|---|---|---|
| `kotlin-language-server` | the older community server (fwcd/kotlin-language-server); it works, but sees less upkeep than the JetBrains one | release of https://github.com/fwcd/kotlin-language-server |

Only one server serves `.kt`: to switch, give the `kotlin` entry the other command.

## Problems

- `kotlin-lsp.sh is deprecated` in newer releases: link `bin/intellij-server` of the archive as `kotlin-lsp` instead. These releases bring their own Java runtime.
- Not found: `kotlin-lsp` is not in a folder that was on PATH when numaru started. Restart numaru, or use an absolute path.
- It breaks after an update: the server is young and changes fast. Stay on a release that is known to work.
- It does not start at all: no JDK. Install one, or pass `JAVA_HOME` as shown above.
- Requests time out: the first Gradle import of a big project takes a long time. Raise `timeoutMs` (up to 120000) and wait for the import to finish.
- `.kts` files answer later than `.kt` files. Build scripts take longer to resolve; nothing is wrong.

## Check

```bash
node DIR/scripts/verify.mjs path/to/File.kt --timeout=120000 --wait=30000
```

Then `code_diagnostics` on the same file in the session.
