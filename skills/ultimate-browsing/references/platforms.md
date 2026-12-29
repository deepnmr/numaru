# Tier 1.5: platforms with readers of their own (agent-reach)

Some platforms have a CLI, an MCP server or an API that beats any general fetch, above all Chinese platforms that even a
stealth browser does not reach cleanly. The commands come from the agent-reach project; its own routing and per-category
guides are in `LIB/agent-reach/` (Chinese). None of these tools ships with numaru: each is installed by the user, and
`agent-reach doctor` says which channels work.

| Intent | Category | Read |
|---|---|---|
| web or code search | search | `LIB/agent-reach/search.md` |
| Xiaohongshu, Douyin, Weibo, X, Bilibili, V2EX, Reddit | social | `LIB/agent-reach/social.md` |
| jobs, LinkedIn | career | `LIB/agent-reach/career.md` |
| GitHub | dev | `LIB/agent-reach/dev.md` |
| pages, articles, WeChat articles, RSS | web | `LIB/agent-reach/web.md` |
| YouTube, Bilibili, podcast transcripts | video | `LIB/agent-reach/video.md` |

`LIB/agent-reach/router.md` is the project's own router with the commands that need no setup.

## Without setup

```bash
mcporter call 'douyin.parse_douyin_video_info(share_link: "<URL>")'      # Douyin
yt-dlp --dump-json "<bilibili-url>"                                      # Bilibili; abroad add --cookies <file the user exported>
curl -s "https://www.v2ex.com/api/topics/hot.json" -H "User-Agent: agent-reach/1.0"   # V2EX
yt-dlp --write-sub --skip-download -o "/tmp/%(id)s" "<URL>"              # YouTube and Bilibili subtitles
```

Weibo and other pages read through Jina Reader need `JINA_API_KEY` now (see [archives.md](archives.md)).

## With access the user has

Set a channel up only with credentials the user has and gives you: `TWITTER_*` variables for twitter-cli, `gh auth login`
for GitHub, a transcription key (Groq) for podcasts, a logged-in session for LinkedIn and Xiaohongshu. Never take them out
of a browser: when a channel needs cookies, the user exports them and names the file.

## Where the LIB text is older than what holds

- Agent-Reach must be 1.6.2 or later (`agent-reach --version`): older ones follow a short link to local files and addresses
  of the internal network. Commands and channels change; when one fails, read the project's current README at
  https://github.com/Panniantong/Agent-Reach.
- Where a text there adds `--cookies-from-browser`, use `--cookies <file>` with a file the user exported.
- Xiaohongshu: a note cannot be read by its bare id; every note carries a signed token. Search or read the feed first and
  read with the address or id from the result. Writing (post, comment, like) works again since xiaohongshu-cli 0.6.4.
- X with twitter-cli: export the session cookie of an account you have access to and put the `auth_token` and `ct0` values
  into the variables twitter-cli's documentation names. Automatic extraction does not work over SSH, in Docker or headless.
- WeChat articles through Camoufox: `agent-reach run wechat-article "<URL>"` instead of a script path in `~/.agent-reach`.
- Xiaoyuzhou podcasts: `agent-reach run xiaoyuzhou transcribe "<URL>"` instead of a script path.
- Temporary output goes to `/tmp`, never into the user's project. Keep nothing of these tools in `~/.agent-reach` unless the
  user set that up.
- The router's `mcporter_list_servers()` is a tool of another harness; run `mcporter list` in `bash` instead.

## Limits that do not change

Frequent calls (bulk searches, deep comment pages) trigger captchas on Xiaohongshu; leave two or three seconds between
operations. Do not call X followers or following often from a server address: the account can be banned. Bilibili answers
412 to addresses abroad without cookies. A YouTube auto subtitle repeats lines and needs cleaning; comments from
`--write-comments` are scraped and incomplete.
