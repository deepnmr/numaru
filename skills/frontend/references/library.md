# The library

`LIB` is explained at the top of the skill. Take two or three candidates, then read one style guide and one brand design whole.

## Style guides: `LIB/taste-skill/`

`taste-skill` neutral and safe, with dials for variety, motion and density. `gpt-tasteskill` strict and bold, scroll scenes with GSAP. `minimalist-skill` paper-like, one color. `brutalist-skill` Swiss, mechanical. `soft-skill` calm and expensive. `redesign-skill` repairs what exists. `image-to-code-skill` picture, then code. On top: `output-skill`, `stitch-skill`. Pictures only: `imagegen-frontend-web`, `imagegen-frontend-mobile`, `imagegen-brandkit`.

## Brand designs: `LIB/open-design/<name>.md`

Colors with roles, type, parts with states, distances, shadows, do and don't, behaviour at other widths. Written by observers, not by the brands. The names belong to their owners.

| Field | Names |
|---|---|
| AI | `claude` warm paper, terracotta · `cohere` bright gradients, data · `elevenlabs` dark cinema, sound waves · `minimax` dark, neon · `mistral.ai` sparse, violet · `ollama` terminal, one color · `opencode.ai` dark, for developers · `replicate` white, code first · `runwayml` dark film · `together.ai` blueprint · `voltagent` black, emerald · `x.ai` stark black and white |
| Developer tools | `cursor` dark, gradient accents · `expo` dark, tight letters · `lovable` playful gradients · `raycast` dark chrome, vivid accents · `superhuman` dark, keyboard, violet glow · `vercel` black and white, exact · `warp` blocks in a terminal |
| Data and services | `clickhouse` yellow, technical · `composio` dark, colorful icons · `hashicorp` sober black and white · `mongodb` green, documents · `posthog` playful, dark · `sanity` red, editorial · `sentry` dense dark dashboards · `supabase` dark emerald, code |
| Work | `cal` neutral, simple · `intercom` friendly blue, conversation · `linear.app` minimal, exact, violet · `mintlify` green, for reading · `notion` warm, serif headings · `resend` dark, code type · `zapier` orange, drawings |
| Creative | `airtable` colorful, ordered · `clay` organic shapes · `figma` many colors · `framer` black and blue, motion · `miro` yellow, endless canvas · `webflow` blue, polished |
| Money | `binance` yellow on black, urgent · `coinbase` blue, trust · `kraken` violet, dense · `mastercard` cream, round shapes · `revolut` dark, gradient cards · `stripe` violet gradients, light type · `wise` bright green |
| Shops | `airbnb` coral, photographs · `meta` photographs, blue actions · `nike` huge capitals, full pictures · `shopify` dark cinema, neon green · `starbucks` greens on cream |
| Media and technology | `apple` white space, product pictures · `ibm` ordered, blue · `nvidia` green on black · `pinterest` red, brick grid · `playstation` three surfaces, cyan · `spacex` black, full pictures · `spotify` green on dark, covers · `theverge` mint and violet, loud type · `uber` black and white, tight · `vodafone` monumental capitals, red · `wired` dense newsprint |
| Cars | `bmw` dark, exact · `bugatti` black cinema · `ferrari` black and white, rare red · `lamborghini` black, gold · `renault` aurora gradients, square buttons · `tesla` almost nothing, full pictures |

## By mood

| Mood | Look at |
|---|---|
| expensive | `apple` `stripe` `vercel` `linear.app` |
| paper, reading | `notion` `wired` `claude` |
| raw, industrial | `nike` `bugatti` `vodafone` |
| dark cinema | `runwayml` `elevenlabs` `superhuman` `shopify` |
| terminal | `vercel` `warp` `voltagent` `ollama` |
| warm, soft | `airbnb` `notion` `intercom` `mastercard` |
| dense data | `sentry` `kraken` `posthog` `clickhouse` |
| sporty, hard contrast | `nike` `uber` `tesla` `binance` |
| playful | `figma` `airtable` `zapier` `lovable` |
| launch of an app or agent that works in a browser | `aside.md` in this folder, `raycast` `superhuman` |

## Not in the list

Open Design has about eighty more. Its folder names have hyphens for dots:

- list: `https://api.github.com/repos/nexu-io/open-design/contents/design-systems?ref=6afe7eae156bfa29251a51fd0636649c257f7444`
- one: `https://raw.githubusercontent.com/nexu-io/open-design/6afe7eae156bfa29251a51fd0636649c257f7444/design-systems/<folder>/DESIGN.md`

Read them with `web_fetch`. If the brand is not there either, measure its site (`from-a-site.md`) or take the nearest mood.
