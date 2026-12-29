# TypeScript and JavaScript

| | |
|---|---|
| Entry in `codetools.servers` | `typescript` (numaru has it by default) |
| Program | `typescript-language-server --stdio`; in a project with TypeScript 7 or later its own `tsc --lsp --stdio` |
| numaru's endings | `.ts .tsx .js .jsx .mjs .cjs .mts .cts` |

## Install

The same on macOS, Linux and Windows, inside the project:

```bash
npm install -D typescript typescript-language-server
```

Up to TypeScript 6 the server is only a bridge to `tsserver`, which comes with the `typescript` package; without it the server starts and then reports that it cannot find tsserver. Install both. TypeScript 7 has no tsserver and speaks LSP itself: `npm install -D typescript` is enough, and numaru starts the compiler of the project. The nearest `node_modules` above a file decides, so packages of one repository can use different versions. This works only for a real `node_modules` inside the trusted folder, not for a linked one, and only while the entry has numaru's own command. numaru takes `node_modules/.bin/typescript-language-server` once the folder is trusted. A global `npm install -g` also works, but it changes the user's machine: only when they ask for it.

```bash
command -v typescript-language-server || ls node_modules/.bin/typescript-language-server
```

## Settings

Nothing is needed. Options for the server go under `initialization`; they are laid over numaru's own (`tsserver.useSyntaxServer: "never"`, `disableAutomaticTypingAcquisition: true`):

```json
{ "codetools": { "servers": {
  "typescript": { "command": "typescript-language-server", "args": ["--stdio"], "extensions": [".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".mts", ".cts"], "initialization": { "maxTsServerMemory": 8192 } }
} } }
```

`tsconfig.json` and `jsconfig.json` of the project are read as usual.

## Other servers

| Program | When | Install |
|---|---|---|
| `deno lsp` | Deno projects | Deno itself |
| `biome lsp-proxy --stdio` | Biome as linter and formatter | `npm install -D @biomejs/biome` |
| `vscode-eslint-language-server --stdio` | ESLint findings | `npm install -D vscode-langservers-extracted` |
| `oxlint --lsp` | fast Oxc lint | `npm install -D oxlint` |
| `vue-language-server --stdio` | `.vue` | `npm install -D @vue/language-server` |
| `svelteserver --stdio` | `.svelte` | `npm install -D svelte-language-server` |
| `astro-ls --stdio` | `.astro` | `npm install -D @astrojs/language-server` |

numaru starts one server per ending: the first entry whose list has it. To use Deno or Biome for `.ts`, give the entry `typescript` that command (`"command": "deno", "args": ["lsp"]`), or take the endings out of `typescript` and put them into a new entry. `.vue`, `.svelte` and `.astro` get their own entries (`vue`, `svelte`, `astro`). The Vue, Svelte and Astro servers usually want initialization options, for example the path of the TypeScript SDK; put those under `initialization` and try them with `verify.mjs` before you rely on them.

## Problems

- Not found: the program is in `node_modules/.bin` but the folder is not trusted yet, or a global install is in a folder that was not on PATH when numaru started. `$(npm prefix -g)/bin` is that folder.
- "Could not find tsserver": the `typescript` package is missing.
- The server ends at once although TypeScript 7 is installed: its `node_modules` is above the folder numaru was started in, or is a link.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.ts
```

Then `code_diagnostics` on the same file in the session.
