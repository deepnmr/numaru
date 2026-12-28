# Dockerfile

| | |
|---|---|
| Entry in `codetools.servers` | `dockerfile` (not a numaru default; the user adds it) |
| Program | `docker-langserver --stdio` |
| Endings | `.dockerfile` |

## Install

The same on macOS, Linux and Windows, inside the project:

```bash
npm install -D dockerfile-language-server-nodejs
```

The package gives the program `docker-langserver`. numaru finds `node_modules/.bin/docker-langserver` once the folder is trusted. A global `npm install -g dockerfile-language-server-nodejs` also works, but it changes the user's machine: only when the user agrees.

```bash
command -v docker-langserver || ls node_modules/.bin/docker-langserver
```

## Settings

The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "dockerfile": { "command": "docker-langserver", "args": ["--stdio"], "extensions": [".dockerfile"] }
} } }
```

numaru picks a server by the ending of the file name (`extname`). A file named just `Dockerfile` or `Containerfile` has no ending, so numaru cannot send it to any server. Only names such as `app.dockerfile` or `Dockerfile.dockerfile` get checks. `detect.mjs` counts `Dockerfile` and `Containerfile` as `.dockerfile` only to find out that the project uses Docker; that does not make numaru route them.

numaru sends initialization options only when the entry has them under `initialization` and answers settings requests with null, so the server runs with its defaults.

## Other servers

There is none to switch to.

## Problems

- Not found: the folder is not trusted yet, or a global install is in a folder that was not on PATH when numaru started.
- `Dockerfile` gets no diagnostics: the name has no ending. Check a copy named `x.dockerfile`, or keep build files under such names.

## Check

```bash
node DIR/scripts/verify.mjs path/to/app.dockerfile
```

Then `code_diagnostics` on the same file in the session.
