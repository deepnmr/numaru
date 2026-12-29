# Design: what must exist, and which style

`LIB` is explained at the top of the skill.

## Where showpieces turn out flat

This section and the last one are for pages that were asked to impress. A tool, a dashboard, a report or a settings page is right when it is quiet and clear; do not decorate it.

Effort drains into build, lint and tests, and the surface gets what is left. Two places show it first:

- **The object in the middle of the hero.** It needs light, shadow, material and depth: a generated picture, or drawn with real gradients and layers. Circles and rounded boxes in one color are not an object.
- **The ground behind it.** A band of light, a gradient with several stops, a texture, a picture. Not one fill.

Material follows the brand. Dark and glossy wants tint, blur, a bright rim, sheen and glow together. Bright and playful wants filled gradients, soft deep shadows and one lit object. A lone blur is not glass.

## Gate 1: `DESIGN.md`

Look for `DESIGN.md`, `design-system.md` or `design-tokens.md` in the project's root, then `docs/`, then `src/`.

**Found:** read it whole. Everything you make uses its names. Missing value: write it there first.

**Not found:** `design-system.md` in this folder says how it is built. Then by case:

- *New.* Choose from `library.md`, read one style guide and one brand design whole, and before you take any value write one or two sentences: mood, signature material, story of the colors, and the moment a visitor will remember. For an ambitious task sketch two or three directions that really differ and take the boldest one you can defend. The average of three is the template.
- *Interface with recurring looks.* Write down what is there, before you change anything.
- *Interface without shared parts.* The question from the skill, case 4.

**What makes the source special must survive.** Usually a rich source is boiled down to a dark page with one accent. Carry over, and say from where: the full recipe of raised surfaces with its layers; a color ramp with several stops, not one color in ten opacities; the typefaces for display, text and code; one interaction as signature. Test: could this `DESIGN.md` describe any dark software page? Then it is not done.

## Gate 2: parts before pages

Section 5 of `DESIGN.md` names every part and its states. Each stands on a showcase page and has been looked at in all states on phone, tablet and desktop. Only then compose screens.

## Gate 3: React tools

With `react` in `package.json`: `react.md`, first section. They are for development only and the user can decline them.

## Which style

Go down the list. The first match decides; the additions at the end apply on top.

1. **A brand or site is named.** `LIB/open-design/<brand>.md` gives colors, type and parts; the style guide comes from the next points, `taste-skill` if nothing else fits. Not in the library: `library.md` says where more are. **None is named and there is no model:** choose one by mood from `library.md`. New work always has a brand design as its source of values; without one you fall back on habit.
   **A direction is named instead** (brutalism, glass, bento, retro): its sheet *and* the whole design beside it, both from `library.md`, "Directions".
2. **How ambitious is it?** Decide this before mood words, because a wrong answer here is how an ambitious task ends plain.
   - *Showpiece*, only when the request says so: glossy, glass, premium, luxury, "beautiful", "wow", for a launch, like a well-known product. `soft-skill` or `gpt-tasteskill`, and always a rich brand design with it (`supabase`, `linear.app`, `vercel`, `stripe`). Never `taste-skill`. Quiet restraint is wrong here.
   - *Everything else*, also when nothing is said: `taste-skill`; restraint is right. Glass, blur and clouds of color look dated unless the brand or the model has them.
3. **Something that exists shall get better.** `redesign-skill` instead of a style guide. It inspects before it changes. Not for new pages.
4. **Picture first.** `image-to-code-skill` with `imagegen-frontend-web` or `imagegen-frontend-mobile`. Also the usual way for a new showpiece without a model.
5. **Only pictures.** One of the `imagegen-` guides and nothing else, else you end up writing code.

| Words | Style guide in `LIB/taste-skill/` |
|---|---|
| minimal, clean, editorial, like Notion | `minimalist-skill.md` |
| raw, Swiss, industrial, experimental | `brutalist-skill.md` |
| premium, calm, expensive, elegant, glass | `soft-skill.md` |
| award-winning, cinematic, scroll-driven, "go wild" | `gpt-tasteskill.md`, with `ambience.md` |
| neutral, or nothing said and no ambition | `taste-skill.md` |

**On top of any style:**

| When | Add |
|---|---|
| work came back with gaps, "TODO" or half parts | `LIB/taste-skill/output-skill.md` |
| Google Stitch, or `DESIGN.md` as a document to hand on | `stitch-skill.md`, finished example in `stitch-design-example.md` |
| a page gets new or changed words, and that is every new page | `LIB/taste-copywriting/taste-copywriting.md` |
| fixed bars and scrolling areas | `layout.md` |
| controls that react | `interaction.md` |
| atmosphere, headlines, scroll scenes, card light | `ambience.md` |

One style guide at a time: they contradict each other on purpose. Any brand design goes with any style guide. The brand says what it looks like, the guide how it is carried out. Two or three long texts are right, ten are noise.

If the user says "no, plainer", change the source instead of arguing. If after two readings the direction is unclear, ask one question: this or that?

## Before the first line of code

1. Read `package.json`. Nothing about motion, icons or Tailwind is there until you have seen it, and versions differ: Tailwind 4 uses `@tailwindcss/postcss` or its Vite plugin, Tailwind 3 its own configuration.
2. Keep the way the project styles things: modules stay modules. The sources decide the look, not the tools.
3. Full-height heroes use `min-height: 100dvh`; `100vh` jumps on phones.
4. In Next.js, motion and state sit in small client components at the ends of the tree, not on the page.
5. No `any` and no ignored errors to make a borrowed part fit. Adapt the part.
6. A look that is used twice goes into section 5.

## Relapse check

Search your own styles before you show anything. Each hit means you fell back on habit:

- a typeface that `DESIGN.md` does not name, often `Inter` or the system's
- `backdrop-filter: blur` as the only thing that makes "glass"
- one brand color with changing opacity where a ramp was agreed
- what `scripts/draft-guard.mjs` finds, and the rest of section 3 in `floor.md`
- violet to blue gradients, three equal cards in a row, the same large corner on everything, filler text

## Last section: raise it

For showpieces. `/visual-qa` finds faults. Whether the page is dull it cannot tell you. Put it next to the source you chose. If yours looks like less, work on it in this order: layers and light of surfaces; steps of the color ramp (OKLCH helps); the object in the hero as real material; the one signature moment. Then take new pictures. Done means both: no faults, and nothing that could stand on any page.
