/** Pass only runtime and toolchain settings to external utilities. */
export function childEnvironment(): NodeJS.ProcessEnv {
  return Object.fromEntries(
    [
      "PATH", "HOME", "LANG", "LC_ALL", "TMPDIR", "TMP", "TEMP",
      "SystemRoot", "USERPROFILE", "GOPATH", "GOROOT", "RUSTUP_HOME", "CARGO_HOME",
    ].flatMap((key) =>
      process.env[key] === undefined ? [] : [[key, process.env[key]]],
    ),
  );
}
