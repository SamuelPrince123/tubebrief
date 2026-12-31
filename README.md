# TubeBrief

**Paste one or many YouTube links. Get a clean, timestamped script and a structured summary for each video — separately, side by side, and ready to export.**

TubeBrief is a small full-stack web app: a static frontend (no build step, no framework) plus one Node.js server that reads public YouTube captions and serves the page. It needs **no API keys, no database and no sign-up**. Summaries run for free in your browser; AI summaries are optional.

![TubeBrief home page](docs/screenshot-home.png)

![A TubeBrief result card with summary and timestamped script](docs/screenshot-brief.png)

<img src="docs/screenshot-mobile.png" width="300" alt="TubeBrief results on a phone" />

## What it does

- **Batch input** — paste one link or a messy list. `youtube.com/watch`, `youtu.be`, Shorts, `embed`, `live`, `music.youtube.com`, `youtube-nocookie.com` links, links with timestamps, and bare 11-character video IDs all work. Multiple links on one line are fine. Duplicates are removed and invalid lines are reported before anything runs.
- **One brief per link, in order** — with several links, up to two are analyzed at a time. Each result appears as its own card with a skeleton while it loads; a failed link shows a friendly error card with **Retry** and never blocks the others.
- **Full timestamped script** — every caption cue, grouped into readable paragraphs. Each script has its own search box with match highlighting and a match counter, and clicking an outline timestamp jumps to (and briefly highlights) that part of the script. Timestamps link back to the exact moment on YouTube.
- **Structured summary** — TL;DR, key points, outline (chapters with timestamps), keywords and quick stats. Choose **Concise**, **Balanced** or **Detailed**.
- **Export & copy** — per card: copy summary, copy script, download Markdown, download JSON. Whole batch: copy all summaries, export one Markdown file (summary + full script for every brief), export JSON (including timestamped segments and summary data for every link, plus failed links).
- **Two summary engines**
  - **Local (default)** — extractive summarization in your browser: sentence scoring with TF-IDF, MMR selection for diverse key points, chapter detection, keyword extraction. Runs offline, no key, no cost.
  - **AI (optional)** — bring your own Google Gemini key (default model `gemini-2.5-flash`) or any OpenAI-compatible API (OpenAI, OpenRouter, Groq, a local server…). The model returns a rewritten TL;DR, key points, action items, a "who it's for" note and an outline. If the AI call fails (bad key, rate limit, no internet), TubeBrief falls back to the local summary and tells you why.
- **Polished, accessible UI** — responsive from phone to desktop, keyboard-friendly, respects reduced motion, strict Content Security Policy (no inline scripts or styles), light editorial theme.

## Quick start (local)

Requirements: **Node.js 20 or newer** (developed on Node 26) and internet access to YouTube.

```bash
cd youtube-analyzer
npm install
npm start
```

Open **http://localhost:4173** in your browser.

- Change the port: `PORT=4180 npm start` (PowerShell: `$env:PORT=4180; npm start`, cmd: `set PORT=4180 && npm start`).
- `npm run dev` restarts the server when server files change (Node's `--watch`).
- First start is fast; each video takes roughly 2–5 seconds because the server fetches the watch page, generates a YouTube PoToken, then downloads the caption track.

## Deploy so you can use it from anywhere

The app is a normal Node web service, so it can be hosted for free on [Render](https://render.com) (or any host that runs Node). A **`render.yaml`** blueprint is included.

> **Important — GitHub Pages alone is not enough.** The transcript step cannot run purely in a browser: YouTube blocks cross-origin requests to its watch pages and returns empty caption files without a server-generated proof token (PoToken). The frontend is static and could live on GitHub Pages, but it still needs the API server running somewhere. See [Using a separate frontend and API](#using-a-separate-frontend-and-api).

### 1. Put the project on GitHub

This copy is already published at **<https://github.com/SamuelPrince123/tubebrief>** — skip to step 2 to deploy it from there. To publish it under your own account instead, make `youtube-analyzer` its own repository (recommended, because `render.yaml` sits at its root):

```bash
cd youtube-analyzer
git init
git add .
git commit -m "Initial commit: TubeBrief"
git branch -M main
git remote add origin https://github.com/YOUR-USERNAME/tubebrief.git
git push -u origin main
```

Create the empty repository on GitHub first. `node_modules/` and `.tmp/` are ignored; no secrets are stored in the repo.

<details>
<summary>Pushing the folder from the existing parent repository instead</summary>

If you push the parent repository, set **Root Directory** to `youtube-analyzer` when creating the Render service (the Blueprint's `render.yaml` is only auto-detected at the repository root; in that case create the service manually with the settings below).

</details>

### 2. Deploy with Render (Blueprint)

1. Sign in at [dashboard.render.com](https://dashboard.render.com) and choose **New → Blueprint**.
2. Pick the repository you just pushed. Render reads `render.yaml` and proposes a free web service named `tubebrief`.
3. Click **Apply**. Render runs `npm ci --omit=dev`, then `npm start`, and checks `/api/health`.
4. When the deploy finishes, open the `https://tubebrief-xxxx.onrender.com` URL.

Manual setup (without the Blueprint) uses the same values:

| Setting | Value |
| --- | --- |
| Runtime | Node |
| Plan | Free |
| Root directory | `youtube-analyzer` (only if the repo root is the parent folder) |
| Build command | `npm ci --omit=dev` |
| Start command | `npm start` |
| Health check path | `/api/health` |
| Environment variables | none required (`PORT` is provided by Render) |

Notes about free hosting:

- Free Render services **sleep after about 15 minutes of inactivity**. The first visit or analysis afterwards waits 30–60 seconds while the service wakes up.
- Render's servers use datacenter IP addresses. YouTube sometimes shows those IPs a bot check or refuses caption requests. If links start failing for this reason, retry later or run TubeBrief locally on your own connection — see [Troubleshooting](#troubleshooting).
- No API keys belong on the server. AI keys are entered in the browser and never reach the TubeBrief server.

### Using a separate frontend and API

If you want to host the page on GitHub Pages (or anywhere static) and keep the API on Render:

1. Deploy the API as above and note its URL, e.g. `https://tubebrief-xxxx.onrender.com`.
2. Publish the contents of `public/` with GitHub Pages (or serve `public/` from any static host).
3. Tell the page where the API lives, in one of three ways:
   - In the app: **Engine → Settings → Advanced → API server URL** (saved in this browser only).
   - With a query parameter: `https://YOUR-USER.github.io/tubebrief/?api=https://tubebrief-xxxx.onrender.com`.
   - By including a small script before `js/app.js` that sets `window.TUBEBRIEF_API_BASE = 'https://…'` (if your static host allows editing the HTML).

The API sends `Access-Control-Allow-Origin: *`, so cross-origin calls work. YouTube thumbnails are loaded from `i.ytimg.com`, which the page's Content Security Policy allows. The GitHub Pages copy is only the interface — without the API URL set, “Analyze links” will fail.

## Summary engines

Open **Engine** in the header (or the engine chip next to the summary length) to choose.

### Local summary (default)

No key, no network. Runs in your browser in a few milliseconds:

- Splits captions into sentences with timestamps, drops sponsor reads, greetings, subscribe reminders, credits and other low-value lines.
- Scores sentences with TF-IDF and picks a diverse set with MMR (so key points do not repeat each other).
- Builds a chronological outline (chapters with timestamps and short labels), keywords (unigrams and phrases like "weighted sum") and stats.
- "Concise / Balanced / Detailed" changes the number of key points, outline chapters and keywords.

It is extractive: the TL;DR and key points are sentences taken from the transcript (lightly trimmed), not rewritten prose.

### AI summary (optional, bring your own key)

- **Google Gemini** (default model `gemini-2.5-flash`; get a free key at [Google AI Studio](https://aistudio.google.com/app/apikey)). Requests use Gemini's JSON schema mode.
- **OpenAI-compatible** — set a base URL, model and key (for example `https://api.openai.com/v1` with `gpt-4o-mini`, or another provider). If the provider rejects JSON mode, TubeBrief retries once without it. The provider must allow browser requests (CORS).
- The key is stored in this browser's `localStorage` and sent **only** to the provider you chose. It is never sent to the TubeBrief server. The timestamped transcript sent to the provider is capped at about 90,000 characters; very long videos are truncated and the model is told where it was cut.
- Every AI result is validated and trimmed field by field, with timestamps clamped to the video length. If anything fails — invalid key, rate limit, network, bad response — the card still renders the local summary with a visible warning explaining what happened.

## Input formats

| You paste | Result |
| --- | --- |
| `https://www.youtube.com/watch?v=aircAruvnKk` | analyzed |
| `https://youtu.be/8S0FDjFBj8o?t=12` | analyzed (start offsets are ignored for analysis) |
| `https://www.youtube.com/shorts/jNQXAC9IVRw` | analyzed |
| `https://www.youtube.com/live/…`, `/embed/…`, `music.youtube.com/…`, `youtube-nocookie.com/…` | analyzed |
| `aircAruvnKk` (bare ID) | analyzed |
| Same video twice (even via different URL shapes) | analyzed once; the duplicate is reported |
| `not a link`, `https://vimeo.com/…` | ignored and reported; other valid links still run |

The link box keeps a draft in `localStorage` so a reload does not lose pasted links. Results themselves are not stored on any server and disappear when you reload or clear the page. A browser prompt warns before closing the tab while a batch is still running.

## Limitations (read before filing a bug)

- **Public videos with captions only.** TubeBrief reads YouTube's manual or auto-generated caption track. It does not download audio or transcribe speech itself, so videos with captions disabled, live streams, private, members-only, age-restricted or region-blocked videos cannot be analyzed. The card shows a clear error for these.
- **YouTube changes things.** Caption extraction relies on YouTube's public watch page and timedtext endpoints, plus a BotGuard PoToken generated locally. It needs no login or cookie, but if YouTube changes its internals or dislikes your network, extraction can stop working until the project is updated.
- **Datacenter IPs may be challenged.** Running locally on a home connection works reliably in testing. Cloud hosts (Render, etc.) share IP ranges that YouTube sometimes bot-checks; that is a YouTube-side decision, not something the app bypasses.
- **No persistence.** Results live in the browser tab. Export anything you want to keep. The server keeps no database and logs only request lines (status, duration, video ID, cue count).
- **Rate limiting is in memory.** The API allows 90 transcript requests per minute per IP (honoring `X-Forwarded-For`). Restarting the server resets the counter.
- **AI output is only as good as the model and key.** Local summaries are extractive and can pick imperfect sentences, especially on noisy auto-generated captions. AI summaries are optional and depend on your provider's quota, pricing and browser CORS policy.
- **Not affiliated with YouTube.** Use it on videos you are allowed to process; respect YouTube's Terms of Service and creators' copyright.

## Configuration

| Where | Setting | Default |
| --- | --- | --- |
| Server env | `PORT` | `4173` (Render sets this automatically) |
| Server env | `HOST` | `0.0.0.0` |
| Settings dialog | Summary engine (Local / AI) | Local |
| Settings dialog | Summary length (Concise / Balanced / Detailed) | Balanced |
| Settings dialog → Advanced | API server URL | empty = same origin |

Everything in the settings dialog is stored per browser:

| `localStorage` key | Stores |
| --- | --- |
| `tubebrief.v1.settings` | engine, length, AI provider, model, base URL, API key (plain text — it stays on your device) |
| `tubebrief.v1.apiBase` | optional API server URL |
| `tubebrief.v1.draft` | the current text in the link box |

## HTTP API

The server exposes two endpoints. Both return JSON.

### `GET /api/health`

```json
{ "ok": true, "service": "tubebrief", "version": "1.0.0", "uptimeSeconds": 42 }
```

### `POST /api/transcript`

Request body (JSON, max 16 KB):

```json
{ "url": "https://www.youtube.com/watch?v=aircAruvnKk", "lang": "auto" }
```

`lang` is optional. `"auto"` (default) prefers English manual captions, then manual captions in any language, then English auto-generated captions, then auto-generated captions in the original language. Set `lang` to a code like `"es"` or `"pt-BR"` to prefer that language when it exists.

Success (`200`):

```json
{
  "ok": true,
  "video": {
    "id": "aircAruvnKk",
    "title": "But what is a neural network? | Deep learning chapter 1",
    "author": "3Blue1Brown",
    "thumbnail": "https://i.ytimg.com/vi/aircAruvnKk/hqdefault.jpg",
    "lengthSeconds": 1120,
    "viewCount": 17000000,
    "keywords": ["..."]
  },
  "transcript": {
    "language": "en",
    "languageName": "English",
    "kind": "manual",
    "translated": false,
    "segments": [{ "start": 4.0, "duration": 3.2, "text": "This is a 3." }],
    "text": "This is a 3. …",
    "wordCount": 3363,
    "charCount": 18854
  },
  "meta": { "service": "tubebrief", "version": "1.0.0" }
}
```

Errors use a consistent shape and never expose stack traces:

```json
{ "ok": false, "error": { "code": "VIDEO_UNAVAILABLE", "message": "This video is unavailable. It may be private, deleted or region-blocked." } }
```

| HTTP | `error.code` | Meaning |
| --- | --- | --- |
| 400 | `INVALID_URL`, `INVALID_JSON`, `BAD_REQUEST` | Not a YouTube video link, missing `url`, or malformed body |
| 403 | `PRIVATE_VIDEO`, `LOGIN_REQUIRED`, `AGE_RESTRICTED` | Video is not publicly viewable — captions are not shared |
| 404 | `VIDEO_UNAVAILABLE`, `NO_CAPTIONS`, `NOT_FOUND` | Video is private/deleted/blocked, has no manual or auto captions, or the endpoint does not exist |
| 413 | `PAYLOAD_TOO_LARGE` | Request body is larger than 16 KB |
| 422 | `LIVE_STREAM` | Live or upcoming stream – captions can only be read after it ends |
| 429 | `RATE_LIMITED` | More than 90 requests per minute from one IP |
| 503 | `UPSTREAM_BLOCKED`, `TRANSCRIPT_UNAVAILABLE` | YouTube refused the page, asked the server to verify it is not a bot, or returned no caption text; wait and retry |
| 504 | `FETCH_TIMEOUT` | YouTube took too long to respond |
| 500 | `INTERNAL_ERROR` | Unexpected server error (details are logged, not returned) |

Example with `curl`:

```bash
curl -X POST http://localhost:4173/api/transcript \
  -H "Content-Type: application/json" \
  -d '{"url":"https://youtu.be/jNQXAC9IVRw"}'
```

## Troubleshooting

| Symptom | What to try |
| --- | --- |
| “This video is unavailable” for a video that plays in your browser | Make sure it is public and not age-restricted or region-blocked; check the link opens the video. Auto-generated captions count. |
| “This video has no captions” | Captions are disabled for that video. TubeBrief does not download audio to transcribe it. |
| “YouTube asked this server to verify it is not a bot” / “YouTube did not send back a readable video page” | Wait a minute and press Retry. On a cloud host this can happen intermittently; running locally on a home connection avoids most of it. |
| Analysis works locally but not on Render | Check the Render logs for the video ID and error code. Free instances may still be waking up; retry once the health check passes. |
| Page loads but clicking **Analyze links** says the server is unreachable | Open the page from the server (`http://localhost:4173`), or set the API server URL in **Settings → Advanced** if the frontend is hosted separately. |
| AI summary falls back to local every time | Check the warning under the card: invalid key, quota, provider CORS, or unreachable provider. Gemini is the most reliable browser-side option. |
| Port 4173 is already in use | Start on another port: `PORT=4180 npm start` (PowerShell: `$env:PORT=4180; npm start`). |
| Fonts look different offline | The page loads Instrument Serif and Manrope from Google Fonts and falls back to system fonts without internet. |

## Development

```bash
npm install          # installs bgutils-js 3.1.1 and jsdom 24.1.3 (the only runtime dependencies)
npm test             # 30 unit tests: link parsing, summarizer, exports, AI request handling
npm run smoke        # boots the real server and runs live YouTube checks (needs internet)
npm run dev          # start with --watch
```

- `npm test` needs no internet and no API key.
- `npm run smoke` calls YouTube for two public videos (`jNQXAC9IVRw`, `8S0FDjFBj8o`) plus error paths; expect roughly 10–20 seconds.
- Do not upgrade `bgutils-js` blindly: the 3.1.1 API is what `server/youtube.mjs` uses; 4.x changed it.

### Project structure

```text
youtube-analyzer/
├─ public/                  Static frontend (served by the Node server, or any static host)
│  ├─ index.html            Single page
│  ├─ styles.css            Theme, hero, composer, layout
│  ├─ results.css           Result cards, transcript panel, modal, responsive
│  ├─ favicon.svg, robots.txt
│  └─ js/
│     ├─ app.js             Controller: settings, batch queue, rendering, search, exports
│     ├─ api.js             Fetch wrapper + API base resolution
│     ├─ links.js           YouTube URL parsing and input de-duplication
│     ├─ summarizer.js      Local extractive summarizer (TF-IDF + MMR + chapters)
│     ├─ ai.js              Gemini / OpenAI-compatible AI summaries + validation
│     ├─ format.js          Escaping, transcript grouping, views, exports
│     └─ icons.js           Inline SVG icon set
├─ server/
│  ├─ index.mjs             Zero-framework HTTP server: static files + /api
│  └─ youtube.mjs           Watch-page parsing, PoToken via bgutils-js, caption download
├─ scripts/
│  └─ smoke-test.mjs        End-to-end smoke test against the real server
├─ tests/                   node:test unit tests (links, summarizer, format, ai)
├─ docs/                    README screenshots
├─ render.yaml              Render Blueprint (free Node web service)
├─ package.json             Scripts and two runtime dependencies
└─ LICENSE                  MIT
```

## License

MIT — see [LICENSE](LICENSE). TubeBrief is an independent tool and is not affiliated with or endorsed by YouTube or Google.
