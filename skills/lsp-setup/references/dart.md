# Dart

| | |
|---|---|
| Entry in `codetools.servers` | `dart` (not a numaru default; the user adds it) |
| Program | `dart language-server --lsp` |
| Endings | `.dart` |

## Install

There is no separate package. The server is a subcommand of `dart`, which comes with the Dart SDK and also with Flutter (Flutter carries its own Dart). All that matters is that `dart` is on PATH when numaru starts.

| OS | Command |
|---|---|
| macOS | `brew install dart`, or install Flutter and use the `dart` inside it |
| Linux | the Dart SDK from the package manager or from `https://dart.dev/get-dart`, or Flutter |
| Windows | the Dart SDK or the Flutter SDK, with its `bin` folder added to PATH |

Each of these changes the user's machine: run them only when the user agrees.

```bash
command -v dart
dart --version
```

## Settings

The user puts this into `~/.numaru/agent/layer-data/numaru/settings.json` (the agent cannot write that file):

```json
{ "codetools": { "servers": {
  "dart": { "command": "dart", "args": ["language-server", "--lsp"], "extensions": [".dart"] }
} } }
```

All three fields are required and no other field is accepted. numaru sends no initialization options; the server works well on its defaults and reads `pubspec.yaml` and `analysis_options.yaml` of the project itself. If the entry already ran in this session, start a new session after changing it.

## Other servers

None. The Dart analysis server is the only real choice.

## Problems

- `dart` not found: the SDK `bin` folder was not on PATH when numaru started. Restart numaru with it on PATH, or give the absolute path of `dart` as `command`.
- Only Flutter is installed: its bundled `dart` is fine. Put Flutter's `bin` (or `<flutter>/bin/cache/dart-sdk/bin`) on PATH instead of mixing it with a second Dart install.
- Strange results on new language features: the SDK is old. Check `dart --version` and, with the user's consent, run `flutter upgrade` or update the Dart SDK.

## Check

```bash
node DIR/scripts/verify.mjs path/to/file.dart
```

Then `code_diagnostics` on the same file in the session.
