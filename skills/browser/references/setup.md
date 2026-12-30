# Setting up and checking the engines

`node DIR/scripts/doctor.mjs [--browser=<id>]` prints JSON and exits 0 only when the attached engine is ready.

| Field | Meaning |
|---|---|
| `state` | `ready`, `no-ego`, `ego-broken` or `attached-off` (below) |
| `setting` | numaru's `browser.engine`: `auto` picks ego lite when `ego-browser` is on PATH, `ego` insists on it, `playwright` always uses numaru's own empty profile |
| `ego` | path and version of `ego-browser` |
| `owned` | `library` (playwright-core), `browser` (the Chromium an owned script starts), `cloak` (CloakBrowser, if any) |
| `userBrowser` | the browser the user works in, with `confidence` and `reason`, or `needsChoice` |
| `candidates` | every browser found, with `signals`: `default`, `running`, `used-this-week` |
| `remedy` | the one next step |

| State | Do |
|---|---|
| `ready` | Work. Read `remedy` about logins. |
| `no-ego` | Installing ego lite is the user's step. Say so in one sentence and wait, then run the doctor again. |
| `ego-broken` | Open it yourself first: `open -g -a "ego lite"` on macOS (`-g` leaves the user's window in front), its application elsewhere. Give it a few seconds and run the doctor again. Still `ego-broken`, or it cannot be started: now ask the user to open ego lite and see what it shows. Never quit or restart a running one. |
| `attached-off` | The setting forbids the attached engine. A signed-in task cannot be done; say so. Do not change the setting yourself. |

The owned engine needs `owned.library` and `owned.browser`. If either is missing: `nmr browser install` puts playwright-core
and a Chromium into numaru's own folder. Nothing is installed globally.

**Never start a headless browser because the attached one is missing.** It has none of the user's sessions, so every
login becomes a ladder you should not climb. Say which state you met and ask.

## Where the user's logins are

ego lite has its own profile. When a site is not signed in there, the logins may live in another browser, and ego lite can
import that browser's profile. Importing copies cookies and saved passwords, so it is the user's decision, every time.

To decide which browser that is, go down this list and stop at the first answer:

| Source | Use it when |
|---|---|
| memory | a browser of this user was saved before: pass `--browser=<id>` |
| the user | they named one, as `--browser=<id>` or in `NUMARU_USER_BROWSER` |
| the system default | it is also running or used this week, or no other browser shows use |
| the single browser with use | the default cannot be read and exactly one browser runs or was used |

Otherwise the doctor reports `needsChoice`. Ask the user, save the answer, pass it next time. Do not trust installation:
a browser opened once years ago still has its profile folder. Safari cannot be imported; ask which other browser has
the logins.

Then, only after the user said yes to this browser and profile:

```bash
ego-browser import list                                          # what ego lite sees, with profile folder names
ego-browser import --browser <id> --profile <folder> --no-default
```

Always `--no-default`: without it ego lite makes itself the default browser. Never `--clear-existing-profiles`: it deletes
the profiles ego lite already has.

## Agent here, browser there

numaru's engines run on the machine numaru runs on. If the user's browser is on another machine, numaru has no way to
pair with it: say so and ask. Do not substitute a browser on this machine, which has none of the sessions that matter.

## Diagnosing

```bash
nmr browser status          # numaru's view: auto's choice, ego present, playwright library and browser
ego-browser --version       # ego lite's runtime
ego-browser skill           # the guide that matches the installed ego lite
```
