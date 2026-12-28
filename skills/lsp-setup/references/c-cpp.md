# C and C++

| | |
|---|---|
| Entry in `codetools.servers` | `cpp` for both C and C++ (numaru has no default entry; the user adds it) |
| Program | `clangd --background-index --clang-tidy` |
| Endings | `.c .cpp .cc .cxx .c++ .h .hpp .hh .hxx .h++` |

## Install

| System | Command |
|---|---|
| macOS | `brew install llvm` (clangd is in the LLVM keg, whose `bin` is not on PATH by itself) |
| Debian, Ubuntu | `apt install clangd`; other Linux systems: the clangd package of the distribution |
| Windows | `winget install LLVM.LLVM`, or the installer from `https://releases.llvm.org` |

Other systems: `https://clangd.llvm.org/installation`. Each of these changes the user's machine, so run it only when the user agrees.

```bash
command -v clangd || ls "$(brew --prefix llvm)/bin/clangd"
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json`:

```json
{ "codetools": { "servers": {
  "cpp": { "command": "clangd", "args": ["--background-index", "--clang-tidy"], "extensions": [".c", ".cpp", ".cc", ".cxx", ".c++", ".h", ".hpp", ".hh", ".hxx", ".h++"] }
} } }
```

The key is also the language id numaru sends, so C files are opened as `cpp` as well; clangd still treats them as C from their flags and ending. With Homebrew LLVM, use the absolute path, e.g. `"command": "/opt/homebrew/opt/llvm/bin/clangd"`. numaru sends no initialization options. clangd does not need them: the flags are in `args`, and the rest comes from a `.clangd` file in the project.

## Compile commands

Good diagnostics need a `compile_commands.json`, in the project root or in `build/`. It tells clangd how each file is compiled.

- CMake: `cmake -B build -DCMAKE_EXPORT_COMPILE_COMMANDS=ON`, then link or copy `build/compile_commands.json` to the root.
- Make and other builds: `bear -- make`.

Without this file clangd guesses the flags and reports errors that are not real.

## Other servers

`ccls` is the other C/C++ server. It is used the same way, as entry `cpp` with `"command": "ccls", "args": []`. It reads a `.ccls` file in the project; options it would take at start cannot be sent by numaru.

## Problems

- Not found: Homebrew LLVM is keg-only. Put `$(brew --prefix llvm)/bin` on PATH before numaru starts, or use the absolute path as `command`.
- "File not found" for headers, unknown flags: `compile_commands.json` is missing or out of date. Generate it again after build changes.
- Wrong results in a header: no file that includes it is in the compile database. Add such a file, or give flags in a `CompileFlags` block of `.clangd`.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.cpp
```

Then `code_diagnostics` on the same file in the session.
