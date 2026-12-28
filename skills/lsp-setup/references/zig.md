# Zig

| | |
|---|---|
| Entry in `codetools.servers` | `zig` (not a numaru default; the user adds it) |
| Program | `zls` |
| Endings | `.zig .zon` |

## Install

ZLS has to be built for exactly the Zig version the project uses. Pick the zls release that fits `zig version`. Source and releases: `https://github.com/zigtools/zls`.

| OS | Command |
|---|---|
| macOS | `brew install zls` |
| Linux | a prebuilt release for your Zig version, or `zig build -Doptimize=ReleaseSafe` in the zls source |
| Windows | the matching release from the zls GitHub page, or a build from source |

All of these change the user's machine: run them only when the user agrees.

```bash
command -v zls
command -v zig
zig version
```

## Settings

The user adds this to `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "zig": { "command": "zls", "args": [], "extensions": [".zig", ".zon"] }
} } }
```

numaru sends initialization options only when the entry has them under `initialization`. zls finds `zig` on PATH by itself and also reads a `zls.json` file if you need to change its own settings. Start a new session after changing an entry that already ran.

## Other servers

None.

## Problems

- Crashes, parse errors or no output at all: zls and zig are different versions. This is the most common fault. After every Zig upgrade, install or build the matching zls.
- `zls` not found: its folder was not on PATH when numaru started. Restart numaru with it on PATH, or use the absolute path as `command`.
- Build errors about a missing `zig`: zls calls `zig` for builds, so `zig` itself must be on PATH as well.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.zig
```

Then `code_diagnostics` on the same file in the session.
