# Tier 1: the fetch chain

`node DIR/scripts/fetch.mjs "<URL>"` gets past a block using only general knowledge of WAF products, never knowledge of
the site. The seven rules below exist because each, when skipped, has led to a false "unreachable".

## Seven rules

| | Rule | In practice |
|---|---|---|
| R1 | A blocked ordinary address goes straight to the chain | On 403, 402 or a block page: no `web_fetch`, no curl of your own, no hand-picked headers. Run `fetch.mjs "<URL>"` (add `--selector`, `--device`, `--trace` as useful). Judge by exit code 0 or 1 and read the trace before any retry. A retry follows a failure only: once with `--trace --json`, then with a changed `--device`, `--impersonate-first` or `--referer-strategy` |
| R2 | Status 200 proves nothing | Only a response that passes all checks (below) counts; the program applies them, so never accept a first 200 by eye |
| R3 | The engine stays neutral | No domain, selector or brand of a site in `DIR/scripts/` or its data; `bias-check.mjs` guards it (rule at the end) |
| R4 | Site knowledge is passed per run | A proof selector or a preferred Referer is an option of one run and is never saved into the skill |
| R5 | Published APIs come first | If the platform appears in the index below, use its API; that is the platform's own door, not bias |
| R6 | "Unreachable" needs the full grid | Address forms, TLS fingerprints, Referer values, copies and the browser step must all be spent; the 12-attempt default ensures it. Under R7 the grid continues while you try the API |
| R7 | Lists behind a known WAF: look for the API at once | See below |

**R7 in detail.** It applies only when all of these are true: the first two or three attempts came back `challenge`;
`profile_used` is `akamai_bot_manager`, `cloudflare_turnstile`, `datadome_probable`, `perimeterx_human`, `f5_big_ip` or
`aws_waf`; and the user wants many items (pages of results, "everything", crawling, paging), not one article.

Run the chain through `bg_run`, so it keeps going on its own. In the foreground, load the page in an owned browser (browser
skill), record its requests with `snoop()`, pick those under `/api/` or `/graphql` or ending in `.json`, and call such an
address with a separate `fetch.mjs` run. Work out the response format, then page through it. Whichever route answers first
wins. Why: shops and other single-page apps behind a WAF protect the HTML expensively and the API only with the gateway's
defaults; one look at the traffic (5 to 10 s) plus API calls (about 0.5 s each) beats a complete HTML grid (around a minute).
The chain itself prints an R7 notice once the first two conditions hold. Discovered API addresses live in this run only.
Tell the user which route produced the result.

## What kind of request

| The user gives | Route |
|---|---|
| An address (`https://...`) | the index below; if nothing fits, the chain |
| A handle (`@name`) | the index: the platform's public API or syndication |
| Only words ("AI posts on X") | `web_search` with `site:<domain> <words>` first, then come back with an address |

Korean news and communities: keyword search works only through `web_search`, and new content may be indexed late.

## The index of official and public APIs (Phase 0)

Only endpoints a platform itself published. Details in `LIB/insane-search/` (Korean):

| Platform | Way | Read |
|---|---|---|
| X / Twitter | syndication timeline, oEmbed for one post, `cdn.syndication.twimg.com/tweet-result` for structured JSON; search: `web_search` then oEmbed. A long post that comes back cut: `https://api.fxtwitter.com/<user>/status/<id>`, a relay of a third party. All of these know single posts only: a thread is read in a browser from the start (tier 2) | `LIB/insane-search/twitter.md` |
| Reddit | the `.rss` feeds; `.json` without login is blocked by now; scores and comment counts only through OAuth | `LIB/insane-search/json-api.md`, `LIB/insane-search/rss.md` |
| Bluesky, Mastodon, Stack Overflow, arXiv, CrossRef, OpenLibrary, GitHub, Wayback CDX | public REST, AT or Atom APIs | `LIB/insane-search/public-api.md` |
| Hacker News, Lobsters, V2EX, dev.to, Wikipedia, npm, PyPI | JSON APIs and the address forms that give JSON | `LIB/insane-search/json-api.md` |
| YouTube, Vimeo, Twitch, TikTok, SoundCloud and about 1,800 more | `yt-dlp --dump-json`, subtitles with `--write-sub` | `LIB/insane-search/media.md` |
| Naver search, Naver finance | `search.naver.com` tabs, the finance JSON | `LIB/insane-search/naver.md` |

Everything else goes to the chain.

## The chain

```
probe      one GET with a Safari fingerprint (Safari iOS with --device mobile) and the site root as Referer
validate   status, challenge markers, dead ends of copies, sizes known for challenge pages, proof selectors
detect     WAF products ranked by cookies, headers, server and body; at most the three best are planned
grid       each profile's address forms x TLS targets x Referer values, without the probe again, with a pause of
           150 to 400 ms between attempts (NUMARU_JITTER_MS_MIN, NUMARU_JITTER_MS_MAX)
fallback   the profile's own order: surrogate_* (copies, Phase 2.5), curl_grid_exhaust (done already),
           playwright_real_chrome / playwright_mobile_chrome (Chrome, Phase 3), playwright_mcp (the session's browser)
report     ok, verdict, profile_used, the trace of every attempt, summary, provenance, snapshot_timestamp, trust, and
           untrusted_content, content_origin, prompt_injection_risk, prompt_injection_signals
```

**Success needs all of these:** no challenge marker (`Access Denied`, `Just a moment...`, `DataDome`, `captcha` and the
others in `DIR/scripts/data/markers.json`); no interstitial or redirect stub; not a size known for challenge pages; and,
when you gave `--selector`, at least one selector matches (`strong_ok`). Without selectors a body of 3000 characters or
more is `weak_ok`; a smaller one is a challenge. An unresolved Akamai sensor cookie (`_abck` with `~-1~`) turns strong into
weak. Give a proof selector whenever you know what the content looks like. The selector reader understands tags, `#id`,
`.class`, attribute tests (`=`, `~=`, `|=`, `^=`, `$=`, `*=`), descendant and `>`; other syntax is reported as
`selector_unsupported` and counts as no match.

| Grid axis | Values | Note |
|---|---|---|
| address form | `original`, `mobile_subdomain` (www. to m.), `am_prefix` (m. before a bare host), `drop_www` | rules, no names |
| TLS target | `safari`, `safari_ios`, `chrome99` ... `chrome146`, `chrome_android`, `firefox`, `edge99` ... | each profile has a list to try last |
| Referer | `self_root`, `google_search`, `none` | |

`--device desktop` keeps only desktop targets; `--device mobile` keeps only mobile targets and adds `mobile_subdomain`;
`auto` follows the profile.

**Browser steps.** `playwright_real_chrome` starts the installed Google Chrome (its own TLS stack; a bundled Chromium is
recognised; `NUMARU_BROWSER` names another program, at that cost), visible because Akamai and others detect headless, at 1366 x 900, on the chain's own profile in
`~/.numaru/ultimate-browsing/chrome-profile`: a visit to the site root first, 3.5 s for the sensor, the page, 2.5 s, the
first selector for up to 20 s with one reload if it is missing. `playwright_mobile_chrome` uses the same Chrome with the
iPhone 13 Pro description. Both run up to 90 s; after 100 s, or when the chain is stopped, Chrome is told to close and has 5 s for it. `--headless` hides the window where a desktop cannot show one.
`playwright_mcp` cannot run inside the program: its attempt says so, and you open the address yourself with the `browser`
tool (`open`, then `snapshot`).

**Transport.** `curl_cffi` (default) sends each request with a real browser's TLS and HTTP/2 fingerprint. It needs
`node DIR/scripts/fetch.mjs --install` once, which makes a virtual environment in `~/.numaru/ultimate-browsing/venv`; until
then every attempt says `curl_cffi not installed`. `--transport node` is a plain fetch with browser headers and no
fingerprint: fine for open hosts, nearly useless against a TLS-based WAF.

**What is printed.** The user part of an address and parameters named like a secret (`token`, `sig`, `code`, `session` ...)
appear as `REDACTED` in the trace, `final_url`, `content_origin`, `summary` and errors; the requests themselves are sent
unchanged. The risk is `high` when a page tells a reader to drop its instructions and also speaks of secrets, commands or
sending data, `medium` for one of the two (the first alone, or two of the others), `low` for a mention. Technical
documents reach `low` and at times `medium`; the level is a reason to look, not a proof. `--field` reads values from
the raw HTML, names what is `missing` and gives up to three lines as `evidence`.

## Hints for one run

When the chain fails, retry once with the user's or your own observation: `--impersonate-first safari_ios`,
`--referer-strategy none`, `--selector "<proof>"`, `--device mobile`. Hints count for that run only and are stored nowhere.

## Keeping the engine free of site names

The scripts and their data must work the same for every site, so they contain no site's domain, address, selector or brand.

| Where | Site names |
|---|---|
| `DIR/scripts/**`, `DIR/scripts/data/*.json` | none: no per-site entry, no branch on a host, no site or measured byte size in a profile note |
| SKILL.md and `references/` | as examples for the reader, and in the index of published APIs |
| options of one run | the caller's selectors and hints, gone after the run |

Test for a doubtful entry: would it help every site that uses the same WAF? Then it belongs in that profile; if not, it is
a hint for one run.

A site that will not open: find the failing phase in the trace, then try one run with a hint. Only if one pattern
succeeds at least three times **and** also works for other sites behind that WAF, adjust the profile's targets or address
forms in `DIR/scripts/data/profiles.json`, still without the site's name. Failing that, think about a new WAF profile (a
finer DataDome, Kasada). After any change run `node DIR/scripts/bias-check.mjs`.

## Which file to read when

| Situation | Read |
|---|---|
| the whole grid ends in `challenge` or `blocked`; adding a TLS target | `LIB/insane-search/tls-impersonate.md` |
| the chain goes to a browser step; which one | `LIB/insane-search/playwright.md` |
| a verdict is unclear; when to move to the next phase | `LIB/insane-search/fallback.md` |
| only title, summary, price or author are needed | `LIB/insane-search/metadata.md` |
| clean Markdown of an open page | `LIB/insane-search/jina.md` (it needs `JINA_API_KEY` now, see the skill) |
| an old copy of a dead or changed page | [archives.md](archives.md) |
| updates of a site over time | `LIB/insane-search/rss.md` |

**Where those files differ from numaru:** they name `python3 -m engine`, which is `node DIR/scripts/fetch.mjs` here with
the same options (`--no-retry`, `--no-extract` and the Threads route of their newer engine do not exist here); Playwright
MCP and `mcp__playwright__*` are the `browser` tool or the browser skill's owned engine; `WebFetch` and `WebSearch` are
`web_fetch` and `web_search`; their install lines (`pip install`, `npx patchright`, `claude mcp add`) are not run: use
`--install` and `nmr browser install`. Their template profile in `/tmp` is `~/.numaru/ultimate-browsing/chrome-profile`
here; it is the chain's own, never the user's, and you may delete it to start fresh.
