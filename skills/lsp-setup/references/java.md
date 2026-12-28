# Java

| | |
|---|---|
| Entry in `codetools.servers` | `java` (numaru has no default entry; the user adds it) |
| Program | `jdtls` (Eclipse JDT Language Server) |
| Endings | `.java` |

## Install

jdtls itself runs on a JDK 17 or newer. The project can still target an older Java.

| System | Way |
|---|---|
| macOS | `brew install jdtls` |
| Linux | release archive from `https://github.com/eclipse-jdtls/eclipse.jdt.ls`, unpacked, with its launcher on PATH as `jdtls`; some distributions ship a `jdtls` or `jdt-language-server` package |
| Windows | the same release archive; put the launcher (`bin/jdtls.bat`, or the Python one) on PATH |

All of these change the user's machine: only with the user's agreement.

```bash
command -v jdtls && java -version
```

## Settings

jdtls is slow: the first start resolves the whole classpath and builds the project, which can take a minute or more. The user adds the entry and raises the timings next to `servers`:

```json
{ "codetools": { "timeoutMs": 60000, "diagnosticsWaitMs": 10000, "servers": {
  "java": { "command": "jdtls", "args": [], "extensions": [".java"] }
} } }
```

numaru passes only a few variables to the server, and JAVA_HOME is not one of them. When jdtls cannot find a JDK on macOS or Linux, set it through `env`:

```json
"java": { "command": "env", "args": ["JAVA_HOME=/Library/Java/JavaVirtualMachines/temurin-17.jdk/Contents/Home", "jdtls"], "extensions": [".java"] }
```

On Windows, write a small `.cmd` script that sets JAVA_HOME and calls the launcher, and give its absolute path as `command`. jdtls keeps index data per project in a workspace data folder; the launcher takes `-data <folder>` in `args` to choose it. Options under `settings.java.*` (runtimes, format, import order) cannot be sent by numaru. The defaults suit Maven and Gradle projects with the usual layout.

## Other servers

There is no common alternative. jdtls is the standard, and the official VS Code Java extension runs on it.

## Problems

- Not found: the launcher folder was not on PATH when numaru started.
- The server quits at once: no JDK 17+ found. Set JAVA_HOME as above.
- Timeouts or no results at first: the first index is still running. Raise `timeoutMs` (max 120000) and `diagnosticsWaitMs` (max 30000) and try again.
- Wrong results after big dependency changes: delete the workspace data folder; jdtls then indexes from scratch.
- Symbols do not resolve: `pom.xml` or `build.gradle` is broken. jdtls depends on a working build file.

## Check

```bash
node DIR/scripts/verify.mjs path/to/File.java --timeout=120000 --wait=30000
```

Then `code_diagnostics` on the same file in the session.
