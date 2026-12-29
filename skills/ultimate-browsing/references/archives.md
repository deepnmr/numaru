# Copies: archives, readers and relays (Phase 2.5)

A blocked origin can sometimes be read through a service that holds or fetches a copy. Every copy has a date, and a copy is
not the live page. These services come and go fast: on 2026-08-09 only two of six routes that used to work still did. Check
this page and the registry again every 90 days.

## In the chain

All WAF profiles list `surrogate_wayback` ahead of the browser steps, so once the grid is spent the chain tries the
registry `DIR/scripts/data/surrogates.json` before it starts a browser. That step goes through every entry; fresh ones
come first, and those with no valid `last_verified` or one older than 90 days come last. `--no-playwright` does not skip it.

| `kind` | What the service returns | `provenance` | `trust` |
|---|---|---|---|
| `archive` | a snapshot with its own date | `snapshot`, and `snapshot_timestamp` as the archive states it | `archive` |
| `reader` | the live page, rendered again on the service's server | `live` | from the entry |
| `proxy` | the live page passed through a relay, which can read and alter everything | `proxy` | `untrusted` |

How to report each:

- `snapshot`: always with its date, for example "as archived on 2026-05-03"; never as the page as it is now.
- `proxy`: never as the only source.

Hosts that are not public (this computer, private networks, names without a dot) are never named to a service.

Safety of the entries: a `proxy` runs only with `--allow-proxy` and never receives cookies or an `Authorization` header.
`enabled_env` keeps an entry off until that environment variable exists; `auth_env` sends the variable's value as a bearer
token, to archives and readers only.

Every copy is checked against the target before it counts. It fails when it is shorter than `min_body_bytes`, has status
400 or higher, was answered under another address than `snapshot_url` allows (archive.today sends a copy only after a
redirect; without one the page is a CAPTCHA or "no results"), is a search page posing as a cache, or is a short page that only forwards the reader to the blocked origin.

## The services, best first

| # | Service | State in the 2026-08 probe | Use |
|---|---|---|---|
| 1 | Wayback Machine | working | `curl -sL "https://archive.org/wayback/available?url={URL}"` answers JSON; take `archived_snapshots.closest.url` and `.timestamp`, then `curl -sL "https://web.archive.org/web/{timestamp}/{URL}"`. Avoid the CDX API (`web.archive.org/cdx/search/cdx`, 503 in the probe) unless you need the list of all snapshots |
| 2 | archive.today | works with frequent 429s; its domain changes (archive.ph, then archive.md) | `https://<domain>/newest/{URL}` for each of archive.ph, archive.md, archive.li, archive.is until one gives a real page. A 429 carries a body of a few kilobytes, so look at the body, not the code |
| 3 | Jina Reader | only with a key | `curl -s -H "Authorization: Bearer $JINA_API_KEY" "https://r.jina.ai/{URL}"`. Without a key: 401, and the redirect lands on a Cloudflare check. The old "free, 500 per minute" no longer holds |
| 4 | AMP cache | useless | `{host}.cdn.ampproject.org/c/s/...` returns 200 with about 322 bytes that redirect to the blocked origin: accepting it sends you in a circle |
| 5 | Google cache | closed since July 2024 | `webcache.googleusercontent.com` still returns 200 and tens of kilobytes, but it is the search page with a script redirect |

Wayback fits public pages that were crawled. It fails for sites that forbid crawling in robots.txt, for addresses never
captured, and for single-page apps whose snapshot does not render. The chain's archive.today entry only tries the first
domain; rotate through the others by hand when it fails. The chain rejects 4 and 5 by itself.

## Adding a service

Only services that copy any address qualify, never a particular site. A new entry carries `last_verified` and comes with a
recorded successful probe in the same change. Then run `node DIR/scripts/bias-check.mjs`, and add the host to its allowed
list only if it really is such a general service.
