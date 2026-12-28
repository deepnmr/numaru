# Lua

| | |
|---|---|
| Entry in `codetools.servers` | `lua` (not a numaru default; the user adds it) |
| Program | `lua-language-server` |
| Endings | `.lua` |

## Install

Project page and releases: `https://github.com/LuaLS/lua-language-server`.

| OS | Command |
|---|---|
| macOS | `brew install lua-language-server` |
| Linux | a release from GitHub, or `pacman -S lua-language-server` on Arch (also in the AUR) |
| Windows | a release from the GitHub page, with its `bin` folder added to PATH |

These change the user's machine: run them only when the user agrees.

```bash
command -v lua-language-server
```

## Settings

The user adds this to `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "lua": { "command": "lua-language-server", "args": [], "extensions": [".lua"] }
} } }
```

numaru sends the options an entry has under `initialization` and answers configuration requests with null. lua-language-server also reads a `.luarc.json` in the project root, and that file takes the same settings. For a Neovim config, tell the server the runtime and the `vim` global there:

```json
{
  "runtime": { "version": "LuaJIT" },
  "workspace": { "library": ["/usr/share/nvim/runtime/lua"] },
  "diagnostics": { "globals": ["vim"] }
}
```

Adjust the library path to where Neovim is installed (for Homebrew it is under `$(brew --prefix)/share/nvim/runtime/lua`). For other projects set `runtime.version` to the interpreter in use, for example `"Lua 5.4"`.

## Other servers

None.

## Problems

- Not found: the server's folder was not on PATH when numaru started. Restart numaru with it on PATH, or use the absolute path as `command`.
- "Undefined global `vim`": the `.luarc.json` above is missing or its `workspace.library` points to the wrong folder.
- Standard functions reported as undefined: `runtime.version` does not fit the interpreter (`LuaJIT`, `Lua 5.4`, ...).

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.lua
```

Then `code_diagnostics` on the same file in the session.
