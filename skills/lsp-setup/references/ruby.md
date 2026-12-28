# Ruby

| | |
|---|---|
| Entry in `codetools.servers` | `ruby` (not a default of numaru: the user adds it) |
| Program | `rubocop --lsp` |
| Endings | `.rb .rake .gemspec .ru` |

The program that runs is RuboCop in its LSP mode. It gives RuboCop's findings, formatting and code actions. It is not the `ruby-lsp` gem.

## Install

The same on macOS, Linux and Windows:

```bash
gem install rubocop
```

This installs outside the project, so only with the user's consent. In a Bundler project it is better to add `rubocop` to the `Gemfile` and run `bundle install`; then the version is the one the project pins (see Settings for `bundle exec`). The gem's folder must have been on PATH when numaru started.

Check for `rubocop`, because that is the program numaru starts:

```bash
command -v rubocop
```

## Settings

The user adds the entry to `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "ruby": { "command": "rubocop", "args": ["--lsp"], "extensions": [".rb", ".rake", ".gemspec", ".ru"] }
} } }
```

No initialization options are needed. The project's `.rubocop.yml` decides which cops run, and the server reads it itself. To use the RuboCop of the bundle, start it through Bundler: `"command": "bundle", "args": ["exec", "rubocop", "--lsp"]`.

## Other servers

| Program | When | Install |
|---|---|---|
| `ruby-lsp` | Shopify's Ruby LSP; better navigation than RuboCop alone | `gem install ruby-lsp` |
| `solargraph stdio` | older server for completion and types | `gem install solargraph` |

numaru starts one server per ending. To switch, give the `ruby` entry the other command, for example `"command": "ruby-lsp", "args": []` or `"command": "solargraph", "args": ["stdio"]`.

## Problems

- Not found: `rubocop` is not on numaru's PATH. Having the `ruby-lsp` gem does not help; the entry runs `rubocop`.
- Findings differ from the project's CI: the project pins another RuboCop in its `Gemfile`. Run it inside the bundle with `bundle exec`.
- No diagnostics: `.rubocop.yml` is broken or turns off every cop.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.rb
```

Then `code_diagnostics` on the same file in the session.
