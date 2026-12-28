# React

## 1. Three tools for development

| Tool | For |
|---|---|
| react-grab | copy an element on the page together with its place in the source: the user can show you exactly what they mean |
| react-scan | shows which parts are drawn again, and why |
| react-doctor | reads the code and finds patterns that are slow, unsafe or hard to use |

The usual way is to set them up before interface work. They change the project (`package.json`, the entry file) and run code from npm, so say it in one sentence first. Leave them out if the user or the project wants no further dependencies; for a library without an entry file only react-doctor makes sense; before React 17 none of the first two.

```bash
npx grab@latest init
npx react-scan@latest init
npx react-doctor@latest          # looks only; "install" would also add an instruction file for agents
```

Read the difference afterwards. If a program did not understand the project, do it by hand in the entry file:

```ts
if (import.meta.env.DEV) {          // Vite; elsewhere process.env.NODE_ENV === "development"
  void import("react-grab");
  void import("react-scan");
}
```

Next.js: in `app/layout.tsx` two `<Script strategy="beforeInteractive">` with `//unpkg.com/react-grab/dist/index.global.js` and `//unpkg.com/react-scan/dist/auto.global.js`, under the same condition. Remix and Astro: the same two scripts in the head.

**Nothing of it may reach users.** Build for production, start it, and look:

```bash
curl -s http://localhost:3000 | grep -E 'react-grab|react-scan' && echo "still in there"
```

## 2. Order of a check

Stop at the first step that finds something, and repair it.

1. `npx react-doctor@latest --json`: findings about speed are failures.
2. react-scan in the running development page: open the main page, press the most used control, watch the busiest motion. Parts that are drawn again without a change are failures.
3. Count drawings in a browser test. react-scan has a part without display, `react-scan/lite`. It must be there **before** React starts, so `addInitScript`, not `evaluate`:

```ts
await context.addInitScript({ path: "dist/scan-lite.js" }); // a small bundle: instrument({ onEvent, recordChangeDescriptions: true })
```

   Collect the events of kind `commit` on `window`, read them after the page has settled, and let the test fail on unnecessary ones. Not together with the display of react-scan, and not in the run whose points you report: both cost time.
4. `quality.md`. A hundred points while the page is drawn thirty times over is not done.

## 3. Usual causes

| What one sees | Cause | Repair |
|---|---|---|
| everything is drawn again | context value is a new object each time | `useMemo`, or split the context |
| `memo` has no effect | objects, lists or functions written into the call | move out, `useMemo`, `useCallback` |
| list flickers or loses input | index as `key` | a lasting id |
| slow start | heavy parts at the top | `lazy` with `Suspense`, further down, or on the server |
| effect runs all the time | missing or changing dependencies | steady dependencies, smaller state |
| warning about server and browser | time, language, chance or `window` while drawing | the same first picture on both sides |

If the project uses the React Compiler, much of `useMemo` is its work. Look before you add any.
