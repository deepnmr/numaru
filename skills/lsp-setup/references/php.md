# PHP

| | |
|---|---|
| Entry in `codetools.servers` | `php` (not a default of numaru: the user adds it) |
| Program | `intelephense --stdio` |
| Endings | `.php` |

## Install

Intelephense is written for Node, so Node.js and npm come first. Then, the same on macOS, Linux and Windows, inside the project:

```bash
npm install -D intelephense
```

numaru takes `node_modules/.bin/intelephense` once the folder is trusted. A global `npm install -g intelephense` also works, but it changes the user's machine: only when they ask for it. Its folder (`npm bin -g`) must have been on PATH when numaru started.

```bash
command -v intelephense || ls node_modules/.bin/intelephense
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "php": { "command": "intelephense", "args": ["--stdio"], "extensions": [".php"] }
} } }
```

Without a licence Intelephense runs in its free mode, which covers diagnostics. The premium features (rename, find all implementations, declaration and similar) need a licence key. That key normally goes in the initialization options, and numaru sends none. So the premium features stay off, unless Intelephense finds its licence in some other way; its documentation says which ways exist.

Settings such as `intelephense.environment.phpVersion` cannot be passed either: numaru answers `workspace/configuration` with null, so the server keeps its defaults.

## Other servers

| Program | When | Install |
|---|---|---|
| `phpactor language-server` | written in PHP, no Node needed | see https://github.com/phpactor/phpactor; an install outside the project needs consent |

numaru starts one server per ending. To use Phpactor, give the `php` entry `"command": "phpactor", "args": ["language-server"]`.

## Problems

- Not found: the package is in `node_modules/.bin` but the folder is not trusted yet, or a global install went to a folder that was not on PATH when numaru started. `npm bin -g` names it.
- It does not start: Node.js is missing. Install Node, then install the package again.
- Findings for the wrong PHP version: the version cannot be set through numaru. The server's default stays.
- Rename or implementations missing: these are premium features (see Settings).

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.php
```

Then `code_diagnostics` on the same file in the session.
