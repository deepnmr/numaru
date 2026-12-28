# Bubbletea v2: terminal UIs that work with CJK input methods

For TUIs in 2026, use the **v2 RC** of Bubbletea, not v1. v1 is broken for anyone who types
Korean, Japanese or Chinese: IME composition ends up in the wrong cells. v2 fixes that. This file
is the reference setup.

It is distilled from a floating window manager built on v2 with the explicit goal of getting
IME input right.

## The IME problem in v1, and the v2 fix

v1 positions the cursor in software. It paints a `█` where the cursor should be (a "virtual
cursor") while the terminal's *real* cursor sits at `(0, 0)`.

Every CJK input method breaks under that scheme. The IME candidate window (Hangul composition
choices for Korean, kana to kanji for Japanese, pinyin lookup for Chinese) is anchored to the
terminal's **real** cursor. Under v1 it therefore pops up in the top-left corner while the user
types somewhere in the middle of the screen.

v2 solves it with two changes:

1. **`tea.View{Cursor: *tea.Cursor}`.** `View()` returns a view that *carries* the wanted cursor
   position, and the framework moves the terminal's real cursor to it.
2. **`textarea.SetVirtualCursor(false)`.** The textarea stops painting its own `█` and instead
   reports where it wants the real cursor through `.Cursor()`.

With both, the IME popup appears where the user types.

Side benefits of v2:

- Mouse input is split into `tea.MouseClickMsg`, `MouseMotionMsg` and `MouseReleaseMsg` rather
  than one coarse `MouseMsg`.
- The `View` struct has fields such as `AltScreen` and `MouseMode` instead of `tea.Cmd` setters.
- The rendering pipeline is pluggable and copes better with a high message rate.

## `go.mod`

```go
module github.com/your-org/notes-tui

go 1.23

require (
    charm.land/bubbles/v2   v2.0.0-rc.1
    charm.land/bubbletea/v2 v2.0.0-rc.2
    charm.land/lipgloss/v2  v2.0.0-beta.3
    github.com/mattn/go-runewidth v0.0.19
)
```

v2 is published under `charm.land/`, **not** `github.com/charmbracelet/...`. Charm broke the
import path on purpose so v2 stays apart from v1 until it is stable.

## Smallest correct program

```go
package main

import (
    "fmt"
    "log"

    "charm.land/bubbles/v2/textarea"
    tea "charm.land/bubbletea/v2"
)

type editor struct {
    cols, rows int
    memo       textarea.Model
}

func newEditor() editor {
    memo := textarea.New()
    memo.Placeholder = "Type Korean / Japanese / Chinese here..."
    memo.SetHeight(10)
    memo.SetWidth(60)
    memo.SetVirtualCursor(false) // required line 1: no painted cursor, or IME breaks
    memo.Focus()
    return editor{memo: memo}
}

func (e editor) Init() tea.Cmd { return textarea.Blink }

func (e editor) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
    switch ev := msg.(type) {
    case tea.KeyPressMsg:
        if ev.String() == "ctrl+c" {
            return e, tea.Quit
        }
    case tea.WindowSizeMsg:
        e.cols, e.rows = ev.Width, ev.Height
    }
    var cmd tea.Cmd
    e.memo, cmd = e.memo.Update(msg)
    return e, cmd
}

func (e editor) View() tea.View {
    var v tea.View
    v.AltScreen = true
    v.SetContent(e.memo.View())
    // required line 2: hand the REAL cursor position to the framework
    if c := e.memo.Cursor(); c != nil {
        v.Cursor = c
    }
    return v
}

func main() {
    if _, err := tea.NewProgram(newEditor(), tea.WithAltScreen()).Run(); err != nil {
        log.Fatal(err)
    }
    fmt.Println("bye")
}
```

The two IME lines: `SetVirtualCursor(false)` turns off the painted `█`, and `view.Cursor = cursor`
(from the textarea's `Cursor()`) exports the real cursor position. Without **both**, IME breaks.

## Measuring CJK width with go-runewidth

Under Unicode East Asian Width, Korean, Japanese and Chinese characters are wide: each takes
**two terminal cells**. `len(string)` counts bytes, and `utf8.RuneCountInString` counts runes;
neither gives display width.

Use `github.com/mattn/go-runewidth`:

```go
import "github.com/mattn/go-runewidth"

func cellsOf(s string) int { return runewidth.StringWidth(s) }

// Lay a string onto a cell grid. A wide rune fills its cell plus one empty slot.
for _, r := range line {
    grid = append(grid, string(r))
    if runewidth.RuneWidth(r) == 2 {
        grid = append(grid, "") // stands for the second cell
    }
}
```

`lipgloss/v2` already calls `go-runewidth` inside, so `lipgloss.Width("\u4e2d\u6587")` is 4, not 2.
**Whenever you measure outside lipgloss, call runewidth yourself.**

## Mouse events are typed in v2

```go
case tea.MouseClickMsg:
    // fields: X, Y, Button
    return e.onClick(ev.X, ev.Y, ev.Button)
case tea.MouseMotionMsg:
    return e.onHover(ev.X, ev.Y)
case tea.MouseReleaseMsg:
    return e.onRelease(ev.X, ev.Y)
```

Turn the mouse on through the view:

```go
v.MouseMode = tea.MouseModeCellMotion // alternative: tea.MouseModeAll
```

| Mode | Reports |
|---|---|
| `MouseModeCellMotion` | Clicks, plus motion while a button is held (drag). |
| `MouseModeAll` | All motion, always. Heavier; use it only when you need hover. |

## Components in `bubbles/v2`

```go
import (
    "charm.land/bubbles/v2/help"
    "charm.land/bubbles/v2/key"
    "charm.land/bubbles/v2/list"
    "charm.land/bubbles/v2/spinner"
    "charm.land/bubbles/v2/table"
    "charm.land/bubbles/v2/textarea"
    "charm.land/bubbles/v2/textinput"
    "charm.land/bubbles/v2/viewport"
)
```

Every v2 component that takes text input supports `SetVirtualCursor(false)`. Call it on every
input a user might type CJK into, and assume the answer to "might" is *yes*.

## Styles with `lipgloss/v2`

```go
import "charm.land/lipgloss/v2"

header := lipgloss.NewStyle().
    Border(lipgloss.RoundedBorder()).
    BorderForeground(lipgloss.Color("63")).
    Background(lipgloss.Color("62")).
    Foreground(lipgloss.Color("230")).
    Bold(true).
    Padding(0, 1)

out := header.Render("\u4e2d\u6587")
```

`lipgloss/v2` width and padding handle CJK display width. v1 did too; this is a reminder, not a v2
fix.

## Model-Update-View

```
tea.Program event loop
  repeat:
    msg            <- queue
    model, cmd     =  model.Update(msg)
    view           =  model.View()
    render(view)
    if cmd != nil: go run(cmd), result -> queue
```

Rules:

- **The model is a value, not a pointer.** Bubbletea calls `Update` on a value receiver and
  expects the new value back. Pointer receivers cause subtle bugs where mutated state leaks
  between draws.
- **`Update` is pure.** It does no I/O and starts no goroutines inline. Any I/O is returned as a
  `tea.Cmd`; Bubbletea runs it on a goroutine and delivers the result as a message.
- **`View` only reads.** It builds a `tea.View` and changes no state.
- **A `tea.Cmd` is `func() tea.Msg`.** It runs once, returns one message and ends. For repeated
  work use `tea.Tick` or a command that resends itself.

```go
// Runs once.
func fetchNotes() tea.Cmd {
    return func() tea.Msg {
        notes, err := loadNotes()
        if err != nil {
            return loadFailedMsg{err}
        }
        return notesLoadedMsg{notes}
    }
}

// Fires every second.
func everySecond() tea.Cmd {
    return tea.Tick(time.Second, func(at time.Time) tea.Msg { return tickedMsg{at} })
}
```

## Composing sub-models

```go
type screen struct {
    busy   spinner.Model
    search textinput.Model
    notes  list.Model
}

func (s screen) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
    cmds := make([]tea.Cmd, 3)
    s.notes, cmds[0] = s.notes.Update(msg)
    s.search, cmds[1] = s.search.Update(msg)
    s.busy, cmds[2] = s.busy.Update(msg)
    return s, tea.Batch(cmds...)
}
```

`tea.Batch` runs the commands concurrently, and their results come back in arrival order.

Once a model grows past 250 LOC, give each sub-model its own file:

```
internal/ui/
├── model.go      # root model, wires the parts together
├── list.go       # list state, update and view
├── input.go      # input sub-model
└── spinner.go    # spinner sub-model
```

## Testing with `teatest`

```go
import "charm.land/bubbletea/v2/teatest"

func TestEditor_cjk_input_keeps_cursor_aligned(t *testing.T) {
    // Given
    tm := teatest.NewTestModel(t, newEditor(), teatest.WithInitialTermSize(80, 24))

    // When: two wide CJK runes are typed
    for _, r := range []rune{'\u4e2d', '\u6587'} {
        tm.Send(tea.KeyPressMsg{Code: r})
    }

    // Then
    out := tm.FinalOutput(t)
    require.Contains(t, string(out), "\u4e2d\u6587")
    // two wide runes = 4 cells, so the cursor belongs at column 4
    // ...
}
```

`teatest` drives the model with synthetic messages and exposes the rendered output. Add `autogold`
snapshots for full-view regression tests.

## Mistakes to avoid

| Bad | Why it hurts | Do instead |
|---|---|---|
| `tea.Program` built with `tea.WithoutSignals()` | Ctrl-C stops working | Keep the default signal handling |
| Pointer receivers on the model | Bubbletea relies on value semantics | Value receivers that return the new model |
| `time.Sleep` inside `Update` | Stalls the event loop | `tea.Tick` or an async `tea.Cmd` |
| `fmt.Println` for debugging | Garbles the rendered screen | `tea.Printf`, or log to a file |
| `len(s)` as CJK width | Wrong by a factor of 2 | `runewidth.StringWidth(s)` |
| Bubbletea v1 for an app with text input | Korean/Japanese IME breaks | v2 plus `SetVirtualCursor(false)` |
| Painting your own `█` block cursor in v2 | Fights with `view.Cursor` | Let the terminal draw the cursor |

## When v2 gets slow

- **Render less often.** If the model changes 60 times a second but the screen only needs to
  change once a second, redraw only when a "dirty" flag is set.
- **Put scrollable content in `viewport.Model`.** Do not re-render thousands of lines per
  keystroke.
- **Batch commands.** Returning synchronous `tea.Cmd`s one after another serializes them;
  `tea.Batch` runs them in parallel.
- **Cap the repaint rate with `tea.WithFPS(N)`** while profiling during development.

## When Bubbletea is the wrong tool

- One question, one answer: use `huh`, also from Charm. It is simpler and has no Model-Update-View
  ceremony.
- A long-running daemon that prints status now and then: log with `slog` to stderr, and add a
  `tea.Program` only if it really needs interaction.
- A process that must run without a tty (CI, redirected stdin): `tea.Program` needs a tty for
  input. Check `term.IsTerminal(int(os.Stdin.Fd()))` and fall back to a non-interactive path.

## References

- bubbletea v2 RC: https://github.com/charmbracelet/bubbletea/tree/v2
- bubbles v2: https://github.com/charmbracelet/bubbles/tree/v2
- lipgloss v2: https://github.com/charmbracelet/lipgloss/tree/v2
- crush CLI, an IME implementation in production: https://github.com/charmbracelet/crush
- go-runewidth: https://github.com/mattn/go-runewidth
- Unicode East Asian Width (UAX #11): https://www.unicode.org/reports/tr11/
