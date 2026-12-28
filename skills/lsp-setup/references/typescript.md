# TypeScript and JavaScript

| | |
|---|---|
| Entry in `codetools.servers` | `typescript` (numaru has it by default) |
| Program | `typescript-language-server --stdio` |
| numaru's endings | `.ts .tsx .js .jsx .mts .cts` |
| Endings worth adding | `.mjs .cjs` |

## Install

The same on macOS, Linux and Windows, inside the project:

```bash
npm install -D typescript typescript-language-server
```

The server is only a bridge to `tsserver`, which comes with the `typescript` package; without it the server starts and then reports that it cannot find tsserver. Install both. numaru takes `node_modules/.bin/typescript-language-server` once the folder is trusted. A global `npm install -g` also works, but it changes the user's machine: only when they ask for it.

```bash
command -v typescript-language-server || ls node_modules/.bin/typescript-language-server
```

## Settings

Nothing is needed for the default endings. `.mjs` and `.cjs` files get no server until the entry lists them; the whole entry goes into the settings file, because an entry of the user replaces numaru's entry of the same name:

```json
{ "codetools": { "servers": {
  "typescript": { "command": "typescript-language-server", "args": ["--stdio"], "extensions": [".ts", ".tsx", ".js", ".jsx", ".mts", ".cts", ".mjs", ".cjs"] }
} } }
```

numaru sends no initialization options, so preferences such as inlay hints cannot be set from here. `tsconfig.json` and `jsconfig.json` of the project are read as usual.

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

numaru starts one server per ending: the first entry whose list has it. To use Deno or Biome for `.ts`, give the entry `typescript` that command (`"command": "deno", "args": ["lsp"]`), or take the endings out of `typescript` and put them into a new entry. `.vue`, `.svelte` and `.astro` get their own entries (`vue`, `svelte`, `astro`). The Vue, Svelte and Astro servers usually want initialization options, for example the path of the TypeScript SDK, which numaru does not send; try them with `verify.mjs` before you rely on them.

## Problems

- Not found: the program is in `node_modules/.bin` but the folder is not trusted yet, or a global install is in a folder that was not on PATH when numaru started. `npm bin -g` names that folder.
- "Could not find tsserver": the `typescript` package is missing.
- `.mjs` files have no diagnostics: the entry does not list `.mjs`.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.ts
```

Then `code_diagnostics` on the same file in the session.
