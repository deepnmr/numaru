# C#

| | |
|---|---|
| Entry in `codetools.servers` | `csharp` (not a default of numaru: the user adds it) |
| Program | `csharp-ls` |
| Endings | `.cs` |
| Razor and Blazor | entry `razor`, program `roslyn-language-server --stdio`, endings `.razor .cshtml` (also added by the user) |

## Install

The tool needs the .NET SDK; the runtime alone is not enough. The command is the same on macOS, Linux and Windows:

```bash
dotnet tool install -g csharp-ls
```

This is a global install that changes the user's machine: run it only when the user agrees. Global .NET tools go to `~/.dotnet/tools` (on Windows `%USERPROFILE%\.dotnet\tools`). That folder must have been on PATH when numaru started; if not, restart numaru with it on PATH, or use the absolute path as `command`.

```bash
command -v csharp-ls
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "csharp": { "command": "csharp-ls", "args": [], "extensions": [".cs"] }
} } }
```

No initialization options are needed. `csharp-ls` opens the closest `.sln` or `.csproj` by itself. The solution must restore, so run `dotnet restore` first.

## Razor and Blazor

`.razor` and `.cshtml` files get a separate server, the Roslyn one from https://github.com/dotnet/razor. Its Razor support over `--stdio` starts at version 5.8.0, which is only out as a prerelease. Install it with `dotnet tool install -g roslyn-language-server --prerelease`; as a global tool this also needs the user's consent. Then `command -v roslyn-language-server` must find it. The entry goes next to `csharp`:

```json
"razor": { "command": "roslyn-language-server", "args": ["--stdio"], "extensions": [".razor", ".cshtml"] }
```

## Other servers

| Program | When | Install |
|---|---|---|
| OmniSharp | older projects; it still works, but the Roslyn based servers replace it | release of https://github.com/OmniSharp/omnisharp-roslyn |
| `roslyn-language-server --stdio` | also for `.cs`, instead of `csharp-ls` | as above |

numaru starts one server per ending. To use another one for `.cs`, give the `csharp` entry that command. `csharp-ls` and `roslyn-language-server` are the better choice.

## Problems

- Not found: `~/.dotnet/tools` was not on PATH when numaru started.
- The install fails: the .NET SDK is missing. Install the SDK, then the tool.
- No symbols or empty answers: the solution was never restored. Run `dotnet restore`.
- Razor files get nothing: `roslyn-language-server` is older than 5.8.0 and lacks Razor over `--stdio`. Install again with `--prerelease`.

## Check

```bash
node DIR/scripts/verify.mjs path/to/File.cs
```

Then `code_diagnostics` on the same file in the session. For Razor, check a `.razor` file the same way.
