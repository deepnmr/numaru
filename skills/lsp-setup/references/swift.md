# Swift and Objective-C

| | |
|---|---|
| Entries in `codetools.servers` | `swift`, `objective-c`, `objective-cpp` (no defaults of numaru: the user adds those the project needs) |
| Program | `sourcekit-lsp` |
| Endings | `.swift` for `swift`, `.m` for `objective-c`, `.mm` for `objective-cpp` |

## Install

There is nothing extra to install: `sourcekit-lsp` is part of the Swift toolchain.

| OS | Where it comes from |
|---|---|
| macOS | `xcode-select --install`, or the full Xcode. The toolchain that `xcode-select` points at is the one used. |
| Linux | a toolchain from swift.org; put its `usr/bin` folder on PATH |
| Windows | the Windows toolchain from swift.org, which contains it |

Each of these installs outside the project, so do it only when the user agrees. A folder added to PATH counts only after numaru is started again; an absolute path as `command` also works.

```bash
command -v sourcekit-lsp
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "swift": { "command": "sourcekit-lsp", "args": [], "extensions": [".swift"] },
  "objective-c": { "command": "sourcekit-lsp", "args": [], "extensions": [".m"] },
  "objective-cpp": { "command": "sourcekit-lsp", "args": [], "extensions": [".mm"] }
} } }
```

Do not put `.m` or `.mm` into the `swift` entry: the key is the language id the server gets, so it would read them as Swift and report errors in correct files. No initialization options are needed. To find modules the server needs a SwiftPM `Package.swift` or a `compile_commands.json` in the project. Files that live only in an Xcode project, with neither of these, give weak results.

## Other servers

None worth naming. `sourcekit-lsp` is the official server from Apple and swift.org, and in practice the only one.

## Problems

- Not found: the toolchain folder was not on PATH when numaru started, or `xcode-select -s` changed it later. Restart numaru.
- Old or missing answers on macOS: `xcode-select` points at the wrong Xcode or toolchain. Point it at the right one.
- Poor indexing: there is no `Package.swift` and no compilation database. Add a SwiftPM manifest or generate `compile_commands.json`.
- `.m` and `.mm` files cannot find headers or frameworks: they need a compilation database.
- The first answers take long: on the first open the server builds the module graph. Wait, or raise `codetools.timeoutMs` and `codetools.diagnosticsWaitMs`.

## Check

```bash
node DIR/scripts/verify.mjs path/to/File.swift
```

Then `code_diagnostics` on the same file in the session.
