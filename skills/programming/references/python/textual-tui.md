# Terminal UIs with Textual

Textual sits on top of `rich` and gives you full terminal applications with mouse support, scrolling and a widget model similar to mobile toolkits. It takes the place of curses, urwid and blessed.

## Install

```bash
uv add textual
uv add --dev textual-dev   # gives `textual console` and `textual run --dev` (live reload)
```

## Smallest useful app

```python
from textual.app import App, ComposeResult
from textual.containers import Vertical
from textual.widgets import Button, Footer, Header, Label


class StockApp(App[None]):
    """Tracks how many crates are on the shelf."""

    CSS = """
    #crates {
        background: $boost;
        content-align: center middle;
        height: 3;
    }
    """
    BINDINGS = [("q", "quit", "Quit")]

    crates: int = 0

    def compose(self) -> ComposeResult:
        yield Header()
        with Vertical():
            yield Label("0", id="crates")
            yield Button("Add crate", id="add", variant="primary")
            yield Button("Clear", id="clear", variant="warning")
        yield Footer()

    def on_button_pressed(self, event: Button.Pressed) -> None:
        match event.button.id:
            case "add":
                self.crates += 1
            case "clear":
                self.crates = 0
        self.query_one("#crates", Label).update(str(self.crates))


if __name__ == "__main__":
    StockApp().run()
```

Start it with `uv run python stock.py`. While developing, use live reload: `uv run textual run --dev stock.py`.

## Reactive attributes

`reactive()` is a descriptor. Assigning to such an attribute is observed and the widget redraws by itself, so you no longer need `query_one` followed by `update`.

```python
from textual.app import App, ComposeResult
from textual.reactive import reactive
from textual.widgets import Label


class CrateCount(Label):
    crates: reactive[int] = reactive(0)

    def render(self) -> str:
        return f"Crates: {self.crates}"


class StockApp(App[None]):
    def compose(self) -> ComposeResult:
        yield CrateCount()

    def on_key(self, event) -> None:
        if event.key == "space":
            self.query_one(CrateCount).crates += 1
```

A change calls `render()`, plus `watch_<attr>` and `validate_<attr>` when you define them. Pass `recompose=True` to `reactive()` if a change must run `compose()` again.

## Background work with workers

Never block the event loop. Network, disk and CPU work goes into a worker, created with the `@work` decorator or with `run_worker`.

```python
from textual.app import App, ComposeResult
from textual.widgets import Input, Static
from textual.work import work


class LookupApp(App[None]):
    def compose(self) -> ComposeResult:
        yield Input(id="sku", placeholder="SKU")
        yield Static(id="answer")

    def on_input_submitted(self, event: Input.Submitted) -> None:
        self.lookup(event.value)

    @work(exclusive=True)
    async def lookup(self, sku: str) -> None:
        async with create_async_client(base_url="https://stock.example.com") as api:
            reply = await api.get(f"/items/{sku}")
        self.query_one("#answer", Static).update(f"{reply.status_code}: {len(reply.text)} bytes")
```

With `exclusive=True`, starting a new lookup cancels one that is still running. Workers follow the app lifecycle and are cancelled when the app quits.

Internally `@work` uses asyncio. That does not break the no-asyncio rule: you call Textual's API and never import asyncio yourself. In the worker body, use anyio-friendly libraries such as the async HTTP client (built with the factory from `references/python/httpx2-optimization.md`).

## Actions and key bindings

`BINDINGS` maps keys to `action_*` methods.

```python
class LedgerApp(App[None]):
    BINDINGS = [
        ("ctrl+r", "reload", "Reload"),
        ("ctrl+s", "save", "Save"),
    ]

    def action_reload(self) -> None:
        ...

    def action_save(self) -> None:
        # runs on ctrl+s
        ...
```

A binding can carry `priority=True`, which makes it fire before child widgets see the key.

## Styling

Textual CSS has selectors, variables such as `$primary` and `$boost`, and animations. Put it inline as `CSS = "..."` or in a file referenced by `CSS_PATH = "app.tcss"`.

```css
Button.danger {
    background: $error;
}

#sidebar {
    background: $boost;
    width: 30;
}

Screen {
    background: $surface;
    color: $text;
    layout: vertical;
}
```

In dev mode (`textual run --dev`) press `r` to reload styles.

## Tests

```python
import pytest

from stock import StockApp


@pytest.mark.anyio
async def test_two_clicks_add_two_crates() -> None:
    app = StockApp()
    async with app.run_test() as pilot:
        for _ in range(2):
            await pilot.click("#add")
        assert app.crates == 2
```

The pilot offers `pilot.click(selector)`, `pilot.press("q")`, and `pilot.pause()` to wait for the next frame.

## When Textual is the wrong tool

| Requirement | Pick |
|---|---|
| A one-shot CLI that prints structured output | typer with rich |
| A progress bar inside a script | `rich.progress` |
| Showing query results as a table | `rich.table` |
| A full-screen program with state, input and mouse | Textual |

Colourful output does not make a CLI a TUI. Choose Textual when users will move around inside an interface, not when you just want colour.

## Sources

- Docs: <https://textual.textualize.io>
- Tutorial: <https://textual.textualize.io/tutorial/>
- API: <https://textual.textualize.io/api/>
