# CLI: cobra, slog, caarlos0/env and signals

The default Go CLI skeleton. `cobra` is the de facto framework (Kubernetes, Docker CLI, Helm,
GitHub's `gh`, Hugo). Use it.

## Scaffolding

`cobra-cli` generates the `cmd/` package. It is a global install: do not run `go install`
yourself; if it is missing, tell the user the first command.

```bash
go install github.com/spf13/cobra-cli@latest
cobra-cli init invoicer
cobra-cli add server
cobra-cli add migrate
```

Edit the generated code afterwards. Never regenerate.

## Layout

```
invoicer/
  go.mod  Taskfile.yml
  main.go        at most 30 LOC, calls cmd.Execute
  cmd/
    root.go      rootCmd, persistent flags, slog setup
    server.go    `invoicer server`
    migrate.go   `invoicer migrate`
    version.go   `invoicer version`, version injected at build
  internal/config/  internal/server/
```

## `main.go`

```go
func main() {
    ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
    defer stop()
    if err := cmd.Execute(ctx); err != nil {
        slog.Error("fatal", slog.Any("err", err))
        os.Exit(1)
    }
}
```

`signal.NotifyContext` (Go 1.16+) gives each subcommand a context that Ctrl-C cancels.
Subcommands pass it on to their workers.

## `cmd/root.go`

```go
var (
    configFile string
    debug      bool
    logFormat  string
)

var rootCmd = &cobra.Command{
    Use:   "invoicer",
    Short: "Issue and track invoices",
    Long:  `Longer prose for --help; cobra wraps it.`,
    SilenceErrors: true, // Execute's caller logs them
    SilenceUsage:  true, // no --help dump on every failure
    PersistentPreRunE: func(*cobra.Command, []string) error { return configureLogging() },
}

func init() {
    pf := rootCmd.PersistentFlags()
    pf.StringVarP(&configFile, "config", "c", "", "path to config file (optional)")
    pf.StringVar(&logFormat, "log-format", "text", "log format: text or json")
    pf.BoolVarP(&debug, "verbose", "v", false, "enable debug logging")
}

func Execute(ctx context.Context) error { return rootCmd.ExecuteContext(ctx) }

func configureLogging() error {
    opts := &slog.HandlerOptions{Level: slog.LevelInfo}
    if debug { opts.Level = slog.LevelDebug }
    var h slog.Handler
    switch logFormat {
    case "text":
        h = slog.NewTextHandler(os.Stderr, opts)
    case "json":
        h = slog.NewJSONHandler(os.Stderr, opts)
    default:
        return fmt.Errorf("invalid log-format %q", logFormat)
    }
    slog.SetDefault(slog.New(h))
    return nil
}
```

- Use the `E` variants (`RunE`, `PersistentPreRunE`), which return an error. Never `Run`: no
  error return, and it invites `log.Fatal`.
- Set `SilenceUsage: true` and `SilenceErrors: true` together. By default cobra prints the full
  `--help` after any failure, which is rude in production scripts.
- `ExecuteContext` (cobra 1.8+) exposes the context to every subcommand as `cmd.Context()`.

## Subcommands are thin shims

```go
var listenAddr string

var serverCmd = &cobra.Command{
    Use:   "server",
    Short: "Run the HTTP server",
    RunE: func(c *cobra.Command, _ []string) error {
        ctx := c.Context()
        slog.InfoContext(ctx, "starting", slog.String("addr", listenAddr))
        return server.Run(ctx, listenAddr)
    },
}

func init() {
    serverCmd.Flags().StringVar(&listenAddr, "addr", ":8080", "listen address")
    rootCmd.AddCommand(serverCmd)
}
```

Flags, a log line, hand-off to `internal/server`. Anything bigger breaks the 250-LOC ceiling.

## Positional arguments

```go
var migrateUpCmd = &cobra.Command{
    Use:   "up [N]",
    Short: "Apply N migrations (default: all)",
    Args:  cobra.MaximumNArgs(1),
    RunE: func(c *cobra.Command, args []string) error {
        if len(args) == 0 {
            return migrate.Up(c.Context(), -1) // -1: every pending migration
        }
        steps, err := strconv.Atoi(args[0])
        if err != nil {
            return fmt.Errorf("invalid N: %w", err)
        }
        return migrate.Up(c.Context(), steps)
    },
}
```

Use cobra's validators (`cobra.ExactArgs`, `cobra.MaximumNArgs`, `cobra.OnlyValidArgs`) for
clean help text.

## Typed flags, not strings

```go
// Right
serverCmd.Flags().IntVar(&port, "port", 8080, "port")
serverCmd.Flags().DurationVar(&timeout, "timeout", 30*time.Second, "request timeout")
serverCmd.Flags().StringSliceVar(&allowed, "host", nil, "allowed hosts (repeatable)")

// Wrong: a string parsed later with time.ParseDuration by hand
serverCmd.Flags().StringVar(&rawTimeout, "timeout", "30s", "")
```

`pflag` (under cobra) has typed variants for every common type; parsing and errors are free.

## Env vars behind flags

Pulling in viper just to read env vars is too much. Use `caarlos0/env/v11`:

```go
type ServeSettings struct {
    Addr    string        `env:"ADDR" envDefault:":8080"`
    Timeout time.Duration `env:"TIMEOUT" envDefault:"30s"`
}

var serve ServeSettings

var serverCmd = &cobra.Command{
    Use: "server",
    PersistentPreRunE: func(c *cobra.Command, _ []string) error {
        if err := env.Parse(&serve); err != nil { // environment first
            return err
        }
        if c.Flags().Changed("addr") { // an explicit flag wins
            serve.Addr, _ = c.Flags().GetString("addr")
        }
        return nil
    },
    RunE: func(c *cobra.Command, _ []string) error { return server.Run(c.Context(), serve) },
}

func init() {
    f := serverCmd.Flags()
    f.String("addr", "", "listen address (env: ADDR)")
    f.Duration("timeout", 0, "request timeout (env: TIMEOUT)")
    rootCmd.AddCommand(serverCmd)
}
```

Precedence: **flag (if set) > env > default**. Name the env var in the flag's usage string.

## `version`, injected at build time

```go
// cmd/version.go. Filled by -ldflags; if empty, fall back to debug.ReadBuildInfo.
var commit, date, version string

var versionCmd = &cobra.Command{
    Use:   "version",
    Short: "Print version",
    Run: func(*cobra.Command, []string) {
        ver, rev, built := buildVersion()
        fmt.Printf("invoicer %s (commit %s, built %s)\n", ver, rev, built)
    },
}

func buildVersion() (ver, rev, built string) {
    if version != "" { return version, commit, date }
    info, ok := debug.ReadBuildInfo()
    if !ok { return "dev", "unknown", "unknown" }
    var system, stamp string
    for _, kv := range info.Settings {
        switch kv.Key {
        case "vcs":          system = kv.Value
        case "vcs.revision": rev = kv.Value
        case "vcs.time":     stamp = kv.Value
        }
    }
    return info.Main.Version, rev, stamp + " (" + system + ")"
}

func init() { rootCmd.AddCommand(versionCmd) }
```

```bash
PKG=github.com/acme/invoicer/cmd
go build -o bin/invoicer \
  -ldflags="-X '$PKG.version=v1.2.3' -X '$PKG.commit=$(git rev-parse --short HEAD)' -X '$PKG.date=$(date -u +%Y-%m-%dT%H:%M:%SZ)'" \
  ./
```

Thanks to the `debug.BuildInfo` fallback, `go install` builds report a version with no `-ldflags`.

## Shell completion

```go
var completionCmd = &cobra.Command{
    Use:                   "completion [bash|zsh|fish|powershell]",
    Short:                 "Generate shell completion",
    ValidArgs:             []string{"bash", "zsh", "fish", "powershell"},
    Args:                  cobra.ExactValidArgs(1),
    DisableFlagsInUseLine: true,
    RunE: func(_ *cobra.Command, args []string) error {
        w := os.Stdout
        switch args[0] {
        case "zsh":        return rootCmd.GenZshCompletion(w)
        case "bash":       return rootCmd.GenBashCompletionV2(w, true)
        case "powershell": return rootCmd.GenPowerShellCompletion(w)
        case "fish":       return rootCmd.GenFishCompletion(w, true)
        }
        return nil
    },
}
```

Register it with `rootCmd.AddCommand(completionCmd)`. Users install it with, e.g.,
`invoicer completion zsh > "${fpath[1]}/_invoicer"`.

## Prompts: charm's `huh`

Confirmations, pickers ("which environment?"), multi-field forms:

```go
var proceed bool
err := huh.NewConfirm().
    Title("Apply migrations to PRODUCTION?").
    Affirmative("Yes, do it").
    Negative("Abort").
    Value(&proceed).
    Run()
```

`huh` replaces `survey` (no longer maintained) and styles with `lipgloss`.

## Spinners and progress bars

Unknown duration: `github.com/charmbracelet/huh/spinner`.

```go
err := spinner.New().Title("Fetching...").Action(func() { syncLedger() }).Run()
```

Known total (downloads, batches): `vbauerster/mpb/v8`.

```go
progress := mpb.New(mpb.WithWidth(60))
bar := progress.AddBar(int64(len(batch)) /* , decorators... */)
for _, inv := range batch {
    send(inv)
    bar.Increment()
}
progress.Wait()
```

## `--output json`

Required for any CLI that scripts parse:

```go
rootCmd.PersistentFlags().StringVar(&outputFormat, "output", "text", "output format: text or json")

func emit(v any) error {
    switch outputFormat {
    case "text":
        return printTable(v)
    case "json":
        enc := json.NewEncoder(os.Stdout)
        enc.SetIndent("", "  ")
        return enc.Encode(v)
    }
    return fmt.Errorf("invalid --output %q", outputFormat)
}
```

`text` aligns columns with `lipgloss` tables or `aquasecurity/table`; `json` is for `jq` pipes.

## Errors and exit codes

- Return errors from `RunE`. Cobra hands them back and the `Execute` wrapper logs and exits
  non-zero.
- `os.Exit(1)` lives **only in `main.go`**. Anywhere else makes the subcommand untestable.
- For an intended early stop (user cancelled), return a sentinel and check it in `main`:

  ```go
  var ErrCancelled = errors.New("cancelled by user")
  // main.go, after cmd.Execute:
  if errors.Is(err, cmd.ErrCancelled) { os.Exit(130) } // 128 + SIGINT
  ```

## Testing a command

```go
func TestServerCmd_starts_on_ephemeral_port(t *testing.T) {
    // Given
    var out bytes.Buffer
    rootCmd.SetOut(&out)
    rootCmd.SetErr(&out)
    rootCmd.SetArgs([]string{"server", "--addr", ":0"})

    ctx, cancel := context.WithTimeout(context.Background(), 100*time.Millisecond)
    defer cancel()

    // When
    err := rootCmd.ExecuteContext(ctx)
    // Then
    require.NoError(t, err)
    require.Contains(t, out.String(), "starting")
}
```

`SetArgs` plus `ExecuteContext` is the standard pattern. Use a short deadline when the command
would otherwise block.

## Sources

[cobra user guide](https://github.com/spf13/cobra/blob/main/site/content/user_guide.md),
[pflag](https://github.com/spf13/pflag), [huh](https://github.com/charmbracelet/huh),
[caarlos0/env](https://github.com/caarlos0/env),
[signal.NotifyContext](https://pkg.go.dev/os/signal#NotifyContext).
