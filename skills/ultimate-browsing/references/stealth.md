# Tier 2: a real browser on a blocked host

Reach for a browser when tiers 1 and 1.5 returned nothing or only part, or when the blocked page has to be clicked,
scrolled, photographed or played. The browsers themselves are described in the `browser` skill; read its SKILL.md first.

## 2a. A browser of your own (default)

Your script starts it with a profile that belongs to this task. Against WAFs, Cloudflare and bot scoring use CloakBrowser:
a Chromium build whose fingerprint is changed in the source code itself, started on a profile with a fixed seed.

```js
import { launch, snapshot, snoop } from "<browser skill>/scripts/owned.mjs";
const owned = await launch({ cloak: { profileDir: "<task folder>/cloak" } });
try {
  const watcher = snoop(owned.page);                          // if the page loads its data as JSON, take that
  await owned.page.goto(url);
  console.log(await owned.page.evaluate(() => navigator.webdriver));   // expect false
  console.log(await snapshot(owned.page));
  await owned.page.screenshot({ path: "<task folder>/shot.png" });
} finally {
  await owned.close();                                         // delete the task's profile folder once the task is over
}
```

Because the seed stays with the profile, the site meets the same browser on every visit. Leave `navigator.webdriver`
scripts and stealth plugins out; they would fight the patched engine. Starting CloakBrowser proves nothing by itself: check
what the page shows and report any challenge still in the way, then follow the browser skill's escalation table
(overlays, coordinates, challenge widgets). Without CloakBrowser installed, `launch()` falls back to numaru's ordinary
Chromium, which has no stealth: tell the user.

## 2b. The user's own browser

If the blocked flow only works with the user's account, act in the browser where they are signed in rather than copying
their profile: the `browser` tool (`open`, `snapshot`, `click`, `close`) or `ego-browser nodejs` as the browser skill
explains. Their live profile is never launched by you and never cleared of cookies, cache or site data. A result that
depends on their login is never produced with your own browser instead. If ego lite is not ready, the browser skill's
doctor names the user's step; pass it on.

## Signing in with the cookies of an automation account

`DIR/scripts/cookies.mjs` reads cookies of the domains you name from a Chromium-family browser or Firefox on this
computer and decrypts them with the key the operating system holds (macOS Keychain, which prompts the user; Linux secret
service or Chromium's fixed fallback password; Windows DPAPI). It always reads the default profile. On a computer where a
person works that is their live session, which is not copied: use 2b. Run it only where
the profile belongs to the task, for example on a machine or system account made for automation. The cookies go only into a
browser you own.

```bash
node DIR/scripts/cookies.mjs --browser chrome --domain youtube.com --output ~/.numaru/ultimate-browsing/cookies/youtube.json
node DIR/scripts/cookies.mjs --browser chrome --domain youtube.com --inject --cdp 9242   # a browser with --remote-debugging-port=9242
```

| Fact | Consequence |
|---|---|
| the file is written through a temporary file with mode 0600 and never through a symbolic link | still keep it out of shared temp folders and out of any repository |
| an owned script loads it with `injectCookies(owned.context, JSON.parse(text))` | then navigate or reload, the cookies apply from the next request |
| services that tie a session to one device (Google, password managers) reject it in another fingerprint | use 2b for them |
| if session cookies of the big sign-in providers are in the set, `--inject` sends only those | check the count it prints |

Never take a session out of the user's live profile and never wipe anything in it.

## The chain's Chrome

The last step of `fetch.mjs` runs a Chrome of the chain's own to extract HTML ([engine.md](engine.md)). It is part of the
chain, not a browser for you to steer; interaction, QA and screenshots go through the browser skill.
