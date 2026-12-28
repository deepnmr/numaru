# Looking up colors, type, styles, charts, rules

`LIB/ui-ux-pro-max` (`LIB` is explained at the top of the skill) is a collection in tables with a search in Python 3, without further packages. It answers questions. It does not decide on taste: `design.md` and `DESIGN.md` do.

```bash
UX=<absolute path of LIB>/ui-ux-pro-max/scripts/search.py
python3 -B $UX "calm wellness booking" --design-system -p "Project"   # a whole proposal
python3 -B $UX "wellness" --domain color -n 3                         # single questions
python3 -B $UX "long lists" --stack react                             # advice for one technology
```

| `--domain` | Answers |
|---|---|
| `product` | what suits this kind of product |
| `style` | looks, with their features and limits |
| `color` | palettes with roles |
| `typography` | pairs of typefaces |
| `landing` | order of a landing page |
| `chart` | kind of chart for the data |
| `ux` | rules of use, with good and bad examples |
| `icons` | names of symbols |
| `react`, `web` | speed in React, rules for interfaces |

`--stack`: `html-tailwind` `react` `nextjs` `vue` `nuxtjs` `nuxt-ui` `svelte` `astro` `shadcn` `swiftui` `react-native` `flutter` `jetpack-compose`. The program's help also names `threejs`, `angular`, `laravel` and `google-fonts`; those tables are not included.

- Search in English, with the kind of product, the field and two or three qualities. Try other words before you conclude that there is nothing.
- `--persist` writes `design-system/MASTER.md` into the current folder, `--page <name>` a file for one page. Do not use it when there is a `DESIGN.md`; two contracts are none. Take over what you want by hand.
- `--json` for further use.
- Paths in its own `README.md` begin with `skills/ui-ux-pro-max/`; here use the path above.
- A proposal is a draft. Check contrast (4.5 to 1) before a palette goes into `DESIGN.md`.
