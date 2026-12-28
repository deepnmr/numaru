# uv on each platform

`DIR` is the folder of the skill. The uv lane (`uv run --with …`) and the uv start of the Python kernel need uv; `deps.mjs py` prefers it and falls back to pip. Check with:

```bash
node DIR/scripts/uv.mjs
```

It reports whether uv runs, from where, whether it is on `PATH`, and the install or upgrade command for this platform. It changes nothing. Installing uv writes into the user's home folder and edits shell start files, so show the command to the user and run it only when they agree. Until then the skill works without uv: start the kernel with `--site "$(node DIR/scripts/deps.mjs py)"`.

## Install by hand

| Platform | Command | Lands in |
|---|---|---|
| macOS | `curl -LsSf https://astral.sh/uv/install.sh \| sh`, or `brew install uv` | `~/.local/bin/uv`, or Homebrew's prefix |
| Linux, x86_64 and aarch64 | `curl -LsSf https://astral.sh/uv/install.sh \| sh`; without curl `wget -qO- https://astral.sh/uv/install.sh \| sh` | `~/.local/bin/uv` |
| Windows (PowerShell) | `powershell -ExecutionPolicy ByPass -c "irm https://astral.sh/uv/install.ps1 \| iex"`, or `winget install --id=astral-sh.uv -e` | `%USERPROFILE%\.local\bin\uv.exe`, or winget's prefix |
| WSL, Git Bash | the Linux command inside the Unix shell, not the PowerShell one | `~/.local/bin/uv` |
| GitHub Actions | `- uses: astral-sh/setup-uv@v5` | the runner's tool cache |

The Linux installer picks the glibc or musl build by itself. In small containers make sure curl or wget exists first.

## PATH

The official installers put uv in `~/.local/bin` (`%USERPROFILE%\.local\bin` on Windows). New shells usually find it; a shell that was already open needs it once:

- Unix: `export PATH="$HOME/.local/bin:$PATH"`
- PowerShell: `$env:Path = "$env:USERPROFILE\.local\bin;$env:Path"`

`uv.mjs` reports `pathHint` when uv exists there but is not on `PATH`. Homebrew and winget install into prefixes that are already on `PATH`.

## Upgrade

`uv self update` works for binaries from the official installer. Homebrew and winget installs upgrade through their manager: `brew upgrade uv`, `winget upgrade astral-sh.uv`. `uv.mjs` names the right one in `upgrade`.

## Check

`uv --version` prints the version. Then `uv run --with duckdb python -c "import duckdb; print(duckdb.__version__)"` proves that packages resolve.

## Offline

Download the archive for the platform from uv's GitHub releases, unpack it, and put the `uv` binary into a folder on `PATH`. `uv run --with <package>` still needs the network the first time a package is resolved, unless a mirror is set with `UV_DEFAULT_INDEX` (older versions: `UV_INDEX_URL`).
