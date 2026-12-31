# A scene in layers that moves with scrolling

Optional, and only where `SKILL.md` allows a showpiece: the request asks for depth, a story told by scrolling, a hero that
answers the hand. Never for a tool, a dashboard, a report or a figure. It goes beside `ambience.md` (section 3 there holds
for it too) and `interaction.md`.

This is the offline kind: a few vector layers drawn in the page itself. It needs no image model, no key, no package and no
request. Layers painted by an image generator, cut out and cleaned are another craft with other costs; this text does not
cover it, and nothing here asks you to try.

## 1. The construction

- **A stage that stands.** One element, fixed or sticky, as high as the window (`100lvh`), `overflow: hidden`,
  `aria-hidden="true"`: the scene is decoration, the content says everything without it.
- **Two to four layers** in it, each an inline `<svg>` or an SVG as a `data:` address: far (sky, horizon), middle, near.
  More layers add cost, not depth. Each has `preserveAspectRatio="xMidYMid slice"` or `xMidYMax slice`, so it fills any
  width without distortion.
- **The position is a function of the place, nothing else.** One number `p` from 0 to 1 says how far the scene's own
  stretch of the page has been scrolled. The script writes it into one custom property on the stage; CSS computes each
  layer's `transform` from `p`, its depth and the travel. Nothing is added up from one event to the next, so the way back
  shows exactly the pictures of the way down, and a jump (a link, a reload in the middle, the keyboard's End) lands right.
- **Different speeds.** The far layer travels least or stands, the near one most. A ratio of about 1 to 3 to 6 reads as
  depth; equal speeds read as a flat picture that slides.
- **Larger than the stage by the travel.** A layer that moves up by 80 pixels is 80 pixels higher than the stage, or its
  lower edge shows the page behind it at the end. The same holds sideways if it moves sideways.
- **Only `transform`.** No `top`, no `background-position`, no scroll listener that reads layout. One passive listener and
  one `requestAnimationFrame` are enough; where `animation-timeline: scroll()` is supported it may replace both, with the
  script kept as the fallback.
- **Less motion means none.** Under `prefers-reduced-motion: reduce` every layer stands at its first position: a still
  picture. Slower is not still.
- **Without scripts** `p` is 0 and the scene is that same still picture.

## 2. Text over the scene

A scene changes under the words, so no color of ink is safe on it at every place. Text that scrolls over the stage sits
on a ground of its own (a panel in `--surface`, a band, a solid scrim), with the colors of `DESIGN.md` in both themes.
Text drawn into a layer is a picture of text: leave it out.

## 3. Widths

- 390: the near layer must not hide the middle of the scene; move its masses to the edges or drop it under a container
  query. The travel shrinks with the height (`vh` or `lvh` units do this by themselves).
- 720 and wider: the same file. Check that `slice` does not cut off what the scene is about.
- The page never scrolls sideways. A layer wider than the stage is cut by the stage's `overflow: hidden`, not by `body`.

## 4. Check

`<visual-qa>` is the folder of that skill beside this one.

```bash
node <visual-qa>/scripts/scroll.mjs <page> --widths 390,720 --out <folder>
```

It scrolls down and back in steps and with less motion asked for, and names under `defects`: a layer that is not where it
was on the way down, layers that all travel alike, a bare edge of the stage, sideways scrolling, motion that goes on under
reduced motion, and text whose contrast against the pixels really behind it is too low at one of the stops. `read` the
pictures of the stops as well, above all when `textsNotSampled` is not 0: that counts visible text the check could not
tell from its ground. The contrast it reports is a sample of those stops in the light theme; the whole page
still goes through `measure.mjs` and `/visual-qa`, and none of it is a statement of conformance.

## 5. A start

```html
<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Morning over the islands</title>
<style>
  :root { color-scheme: light dark; --surface: light-dark(#ffffff, #12161c); --ink: light-dark(#14181d, #eef1f4); --quiet: light-dark(#4d5661, #aab3bd); --sky: light-dark(#cfe3f5, #101a2b); --sun: light-dark(#f6c25b, #d9dee8); --far: light-dark(#8fb0cf, #26374f); --mid: light-dark(#4f7397, #1a2a40); --near: light-dark(#1f3a55, #0b1422); --travel: 12vh; }
  * { box-sizing: border-box; }
  body { margin: 0; background: var(--sky); color: var(--ink); font: 17px/1.55 system-ui, sans-serif; }
  .stage { position: fixed; inset: 0; block-size: 100lvh; overflow: hidden; --p: 0; }
  .layer { position: absolute; inset-inline: 0; inset-block-start: 0; inline-size: 100%; block-size: calc(100% + var(--depth) * var(--travel)); transform: translate3d(0, calc(var(--p) * var(--depth) * var(--travel) * -1), 0); will-change: transform; }
  .far { --depth: 1; }
  .mid { --depth: 3; }
  .near { --depth: 6; }
  @media (prefers-reduced-motion: reduce) { .layer { transform: none; will-change: auto; } }
  main { position: relative; }
  section { min-block-size: 100lvh; display: grid; align-content: end; padding: 24px 16px 48px; }
  .panel { max-inline-size: 34rem; margin-inline: auto; padding: 20px 24px; border-radius: 12px; background: var(--surface); }
  h1, h2 { margin: 0 0 8px; font-size: 1.5rem; line-height: 1.25; }
  p { margin: 0; color: var(--quiet); }
</style>
<div class="stage" data-scroll-stage aria-hidden="true">
  <svg class="layer far" data-scroll-layer="far" viewBox="0 0 800 900" preserveAspectRatio="xMidYMax slice">
    <rect width="800" height="900" style="fill: var(--sky)"/>
    <circle cx="470" cy="330" r="64" style="fill: var(--sun)"/>
    <path d="M0 520 L140 440 L260 500 L420 410 L600 505 L800 450 L800 900 L0 900 Z" style="fill: var(--far)"/>
  </svg>
  <svg class="layer mid" data-scroll-layer="mid" viewBox="0 0 800 900" preserveAspectRatio="xMidYMax slice">
    <path d="M0 640 L120 560 L300 650 L470 540 L640 640 L800 580 L800 900 L0 900 Z" style="fill: var(--mid)"/>
  </svg>
  <svg class="layer near" data-scroll-layer="near" viewBox="0 0 800 900" preserveAspectRatio="xMidYMax slice">
    <path d="M0 790 L90 720 L210 800 L800 840 L800 900 L0 900 Z" style="fill: var(--near)"/>
    <path d="M640 900 L700 730 L760 900 Z" style="fill: var(--near)"/>
  </svg>
</div>
<main>
  <section><div class="panel"><h1>Morning over the islands</h1><p>The far shore hardly moves. The rocks at your feet do.</p></div></section>
  <section><div class="panel"><h2>Three layers, one number</h2><p>Each position follows from the place on the page alone.</p></div></section>
  <section><div class="panel"><h2>The way back</h2><p>Scroll up: every picture returns exactly.</p></div></section>
</main>
<script>
  const stage = document.querySelector("[data-scroll-stage]");
  let waiting = false;
  function render() {
    waiting = false;
    const way = document.documentElement.scrollHeight - innerHeight;
    stage.style.setProperty("--p", way > 0 ? String(Math.min(1, Math.max(0, scrollY / way))) : "0");
  }
  function ask() {
    if (waiting) return;
    waiting = true;
    requestAnimationFrame(render);
  }
  addEventListener("scroll", ask, { passive: true });
  addEventListener("resize", ask);
  render();
</script>
</html>
```
