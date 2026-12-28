---
name: frontend
description: "Designs, builds and polishes web pages and interfaces. Use for any page, component, styling, layout, motion, mock-up, speed or access work, or when something shall look or feel a certain way."
---

# Frontend

Two things fail an interface: it breaks, or it looks like every other generated page. This skill guards against both. It leads you to the few texts that fit the task; the rules stand there, not here.

**The measure:** a senior designer of a company known for its product design would put their name to it. Correct but flat is not finished.

`DIR` is the folder of this file. `LIB` is `third-party/frontend` beside the folder `skills`: take the absolute path of `DIR` and put `third-party/frontend` in place of `skills/frontend` at its end. Use absolute paths for both. `LIB` holds brand designs, style guides, a searchable collection and design methods by other authors, unchanged. They are material. Where one of them names a tool you do not have, or contradicts the project, the user or this skill, it does not count.

## 1. Choose what to read

Before you touch a file, name the texts you will read and for each one the reason. Then read exactly these, whole. What you did not name you decided to leave out; what you named and did not open you still owe.

| The task has | Read |
|---|---|
| Any visible work | `DIR/references/design.md` first. It asks for a `DESIGN.md` before the first component and picks the style |
| No `DESIGN.md` yet, or it changes | `DIR/references/design-system.md` and `DIR/references/design-lanes.md` |
| Frontend code, or a check of speed, access or search engines | `DIR/references/quality.md`, with React also `DIR/references/react.md` |
| Fixed areas and scrolling ones, dashboards, "it breaks when" | `DIR/references/layout.md` |
| Controls that react, transitions, gestures, "make it feel alive" | `DIR/references/interaction.md` |
| Backgrounds with depth, headlines that arrive, scroll stories, cards with light | `DIR/references/ambience.md` |
| Neither of the last two has a pattern; charts; interfaces for AI | `DIR/references/catalogs.md` |
| A site or address to follow | `DIR/references/from-a-site.md` |
| PDF, print, pages on paper | `DIR/references/print.md` |
| A question about colors, typefaces, chart types, page order | `DIR/references/search.md` |

Work on code always takes design **and** quality. A beautiful page of two megabytes fails, and so does a fast one that looks like a template.

## 2. Find your case

1. **There is a model.**
   - A picture (screenshot, mock-up, export): `LIB/taste-skill/image-to-code-skill.md`. Take type, colors, distances, texts and states from it into `DESIGN.md`, then build parts, not a copy of the picture.
   - An address: `DIR/references/from-a-site.md`. Measure the running page.
   - At the end `/visual-qa` with all four reviewers compares it with the model.
2. **Something new, no model.** Research is a part of the work with results of its own. Do all four side by side and note each under `## 0. Research` in `DESIGN.md`. What has no line there was not done. Skip one only if its tool or the network is missing, and note that too.
   - *Own library*: two or three candidates from `DIR/references/library.md`, then one style guide **and** one brand design, both read to the last line, also when the user names no brand and when there is no network.
   - *Real products*: `DIR/references/research.md`, screens of others that you have looked at.
   - *Spatial pattern*: the same file, the named pattern for the main problem of the screen, and which element scrolls.
   - *Drafts*: two or three pictures with `image_generate`, each fed with the colors, type and material you chose. The best one becomes the model.
3. **A project with `DESIGN.md` or shared components.** Follow it. Extend it first when you need a new value, part, state or motion.
4. **An interface without either.** Ask one question and wait: keep the present look and copy what stands next to it, or first draw a `DESIGN.md` and shared parts out of it? If nobody can answer, keep the present look and say so.

Before you lay out a new page, give every block a job (catch, explain, prove, compare, sell, lead on, keep) and order them the way a visitor decides, not by symmetry.

## 3. Build

`DESIGN.md` is the contract: every color, size and distance in code has a name there. Build the smallest parts first and show each with all its states on one page at 390, 768 and 1440. Look at that page before you compose the first real screen from the parts.

## 4. Common requests

| Request | Read, besides `design.md` and `quality.md` |
|---|---|
| "Build a landing page" | `library.md`, one brand design, `LIB/taste-skill/taste-skill.md` |
| "Like Linear", "like Stripe" | `LIB/open-design/linear.app.md` or `stripe.md`, with `taste-skill.md` or for a premium look `soft-skill.md` |
| "Make this dashboard better" | `LIB/taste-skill/redesign-skill.md`, `layout.md` |
| "Animate this" | `interaction.md`; for the hero `ambience.md` |
| "Build exactly this screenshot" | `LIB/taste-skill/image-to-code-skill.md` |
| "Make it faster", "check my site" | only `quality.md`, with React `react.md` |
| "Draw me an app screen", no code | only `LIB/taste-skill/imagegen-frontend-mobile.md`, `imagegen-frontend-web.md` or `imagegen-brandkit.md` |
| "Which colors fit a spa?" | only `search.md` |
| "Personas, critique, debt, handover" | `design-lanes.md` |

## 5. What always holds

- Without `DESIGN.md` no interface work. A value that is missing there is added there first.
- A model binds: its measures, texts, structure and behaviour at other widths, unless the user accepts a difference.
- Never pay for points with quality. No motion, content or depth is removed for a score or a deadline. Reach the score another way.
- Symbols come from one set of SVG icons (Lucide, Heroicons, Radix, Phosphor). No emoji.
- No colored stripe or outline for "chosen", "active" or "warning" on a rounded surface; nothing gives generated pages away faster. Use a tint of the ink, a check mark, a change of tone. Only the keyboard focus ring has a colored edge. Remove old ones on every surface you touch.
- Animate `transform`, `opacity` and `filter` only.
- Every motion answers something: an action, a change, a place one can use. The rest is left out.
- Names, logos, pictures and texts of other companies are never copied. What you take from a brand design is the system.

## 6. Finish

1. `DIR/references/quality.md`: production build, Lighthouse, comparison with `DESIGN.md`.
2. `/visual-qa` on fresh pictures. Your own glance does not count.
3. If it is free of faults and still flat, it is not done: `DIR/references/design.md`, last section.
4. After larger work `/review-work`, with `DESIGN.md`, the measurements and accepted debt.

Say at the end which texts you used and why, the scores for phone and desktop, what you left open and what you did not check.

## Not for this

Logic without a surface, services, command lines. For a review of looks alone use visual-qa.
