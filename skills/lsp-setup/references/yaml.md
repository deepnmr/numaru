# YAML

| | |
|---|---|
| Entry in `codetools.servers` | `yaml` (not a numaru default; the user adds it) |
| Program | `yaml-language-server --stdio` |
| Endings | `.yaml .yml` |

## Install

The same on macOS, Linux and Windows, inside the project:

```bash
npm install -D yaml-language-server
```

numaru finds `node_modules/.bin/yaml-language-server` once the folder is trusted. A global `npm install -g yaml-language-server` works on every OS too (PowerShell on Windows), but it changes the user's machine: run it only when the user agrees. After a global install, numaru must start again with the npm global folder on PATH.

```bash
command -v yaml-language-server || ls node_modules/.bin/yaml-language-server
```

## Settings

The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "yaml": { "command": "yaml-language-server", "args": ["--stdio"], "extensions": [".yaml", ".yml"] }
} } }
```

Schemas are the usual reason to tune this server, and in numaru they cannot be set through settings: numaru sends initialization options only when the entry has them under `initialization` and answers `workspace/configuration` with null. So `yaml.schemas` globs, `yaml.schemaStore`, `validate`, `completion` and `format` cannot be passed. The server then uses its own defaults.

What still works is a modeline at the top of a YAML file. It names the schema for that file alone, as a URL or a local path:

```yaml
# yaml-language-server: $schema=https://json.schemastore.org/github-workflow.json
```

Schemas for common files (GitHub workflows, kustomization.yaml and many more) are in the SchemaStore catalog at https://www.schemastore.org/. Whether the server matches them by file name on its own depends on its defaults; a modeline is the sure way.

## Other servers

| Program | When | Install |
|---|---|---|
| `redhat.vscode-yaml` | editor extension that ships this same server | editor only |
| `yamllint` | style and lint checks only, not an LSP server | outside the project, with consent |

There is no second LSP server to switch to.

## Problems

- Not found: the folder is not trusted yet, or a global install went to a folder that was not on PATH when numaru started. Restart numaru with that folder on PATH, or give an absolute path as `command`.
- Syntax errors show, but no schema errors: no schema applies to the file. Add a `$schema` modeline.
- The wrong schema is used: the server guessed one from the file name. A modeline in the file pins the right one.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.yaml
```

Then `code_diagnostics` on the same file in the session.
