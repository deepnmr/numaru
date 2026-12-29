# Charts

A chart answers one question at a glance.

**Where will it be seen?** Beside a reply, use the `visualize` skill: it draws in HTML, since a picture ignores the reader's theme and width. Of this file the table of types and the next paragraph still count there, the matplotlib parts do not. In a file, a document or the kernel, draw it with matplotlib (in the Python kernel, or `uv run --with matplotlib` without one), then look at it before handing it over: a chart nobody has looked at proves nothing.

## When to draw one

Draw one when the user asked for it. Draw one unasked when the answer is a shape that prose cannot carry: a development over time, a distribution, a comparison across many categories, a relation between two variables. Do not draw one when a number or a table of five rows answers the question; decoration waters the answer down.

## The question picks the type

| Question | Chart |
|---|---|
| how did X develop over time | line, with a date axis |
| which categories are largest | horizontal bars, sorted by value, largest at the top |
| how is X distributed | histogram (try several bin counts) or a box plot per group |
| does X go with Y | scatter; a trend line only when it helps the eye |
| what is the whole made of | stacked or 100 % bars; a pie only for four slices or fewer |
| many series over time | small multiples instead of one tangle of lines |

## The figures, before the drawing

Read "Figures that hold" in `<visualize>/references/charts.md` (`<visualize>`: the folder of that skill beside this one). It counts for every chart, also for matplotlib: days cut in the reader's time zone, unfinished periods marked, zero told from missing, one figure checked against a second source, totals that equal their parts, small shares taken out of stacked bars. In DuckDB `SET TimeZone = 'Asia/Seoul'` and a `TIMESTAMPTZ` column make `date_trunc('day', …)` cut at that midnight.

## The bar every chart must clear

- The title states the finding ("Seoul passed Busan in March"), not the name of the dataset.
- Axis labels carry units. Ticks stay readable: `fig.autofmt_xdate()` for dates, rotated or shortened category names.
- Size for where it is shown: `figsize=(10, 6)` reads well in a chat; documents want `dpi=150` or more when saving.
- `constrained_layout=True` (or `tight_layout()`) before saving. Cut-off labels are the most common defect.
- Few series: label the lines directly, or put the legend into an empty part of the plot. Many series: grey for context, colour only for the series that answers the question.
- The default colour cycle is fine; no rainbow palettes, no 3D. Sort category bars by value, never alphabetically. `barh` draws the first bar at the bottom, so sort ascending (or call `ax.invert_yaxis()`) to put the largest at the top.

## Korean, Japanese, Chinese and other non-Latin text

matplotlib's default font has no CJK glyphs and draws empty boxes instead, with a `Glyph … missing from font(s)` warning. Before plotting any label or title with such text, pick an installed font that has them, and stop if there is none:

```python
import matplotlib
from matplotlib import font_manager

installed = {font.name for font in font_manager.fontManager.ttflist}
candidates = ["Apple SD Gothic Neo", "AppleGothic", "Malgun Gothic", "Noto Sans CJK KR", "Noto Sans KR",
              "NanumGothic", "Noto Sans CJK JP", "Noto Sans CJK SC", "Source Han Sans K", "WenQuanYi Zen Hei"]
cjk = next((name for name in candidates if name in installed), None)
if cjk is None:
    raise RuntimeError("no CJK font installed: name one with font_manager.fontManager.addfont(path) or ask the user")
matplotlib.rcParams["font.family"] = [cjk, "DejaVu Sans"]
matplotlib.rcParams["axes.unicode_minus"] = False   # keeps the minus sign drawable in these fonts
```

A font file the user points to is registered with `font_manager.fontManager.addfont("/path/font.otf")` and then used by its name. Installing fonts on the machine is the user's call. Any `Glyph … missing` warning in the cell output is a failed chart.

## What to deliver

1. Save a PNG next to the work: `fig.savefig(path, dpi=150, bbox_inches="tight")`.
2. Report its path together with the answer.
3. Close the figure (`plt.close(fig)`) so a long kernel session does not pile them up.

## Look at it: not optional

Open the PNG with `read` and check four things: every label readable and uncut, no empty boxes or garbled characters, nothing overlapping, and the chart really shows what its title claims. A failed check means fix and draw again, not deliver with a remark. This one look catches nearly every chart defect; skipping it is how titles made of boxes reach users.
