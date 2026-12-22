# 🏏 Krikbuzz Live

A live cricket match centre you would keep open all match: ball by ball, under a second, for every
fan at once — with AI commentary, over-by-over predictions, moderated fan chat and "Ask the match"
answers that can only use real data.

**Live demo:** https://krikbuzz-live-pwsf.onrender.com

> The first load may take up to a minute — the demo runs on a free Render instance that sleeps when
> idle. Once it wakes, everything is realtime. Match id `demo` runs forever: a new delivery every
> ~2 seconds, 20 overs, then a fresh match.

| Live feed | Predictions | Chat + AI moderation |
|---|---|---|
| ![live feed](docs/screenshots/live-feed.png) | ![predictions](docs/screenshots/predictions.png) | ![moderation](docs/screenshots/chat-moderation.png) |

| Ask the match | Offline | Reconnect replay |
|---|---|---|
| ![ask](docs/screenshots/ask-the-match.png) | ![offline](docs/screenshots/offline-state.png) | ![reconnect](docs/screenshots/reconnect-replay.png) |

---

## Run it locally

```bash
npm install      # server deps (client deps install automatically)
npm run build    # build the React client
npm start        # http://localhost:8080  — UI + API + WebSocket, one process
```

No database to set up. No API key needed — without one, the AI features fall back to deterministic
answers computed from the database (correct, just less chatty).

**Demo logins**

| Role | Email | Password |
|---|---|---|
| admin | `admin@krikbuzz.test` | `krikbuzz-admin` |
| fan | sign up with any email | your choice |

`.test` is a reserved domain (RFC 2606), so those addresses belong to nobody — they exist only in
this app's database.

### Optional: real AI text

```bash
# free key from https://aistudio.google.com/app/apikey  (Gemini, recommended)
export GEMINI_API_KEY=...
export GEMINI_MODEL=gemini-3.5-flash-lite
npm start
```

Groq and OpenRouter work too — see `.env.example`. The server asks each provider which models the
key can actually use, ranks them, and fails over to the next provider, so a retired model ID or an
exhausted free quota can never break the app. `GET /api/health/details` shows which provider and
model answered.

---

## Feature status

| Requirement | Status | Where to see it |
|---|---|---|
| M1 auth + roles (fan/admin, enforced on the server) | ✅ | demo admin login; `POST /simulate` returns 403 for fans |
| M2 sequenced balls, scorecard correct to legal balls + run rate | ✅ | live scoreboard |
| M3 WS fan-out under 1 s, reconnect replay from `seq` | ✅ | reconnect drill below |
| M4 predictions: lock on over start, one per fan per over, 10 / 3 points, live leaderboard | ✅ | Predictions tab |
| M5 chat: 5 messages per 10 s, AI moderation → 422 | ✅ | Chat tab |
| M6 AI commentary per ball (non-blocking, grounded) + Ask the match with refusals | ✅ | Live feed, Ask tab |
| M7 mobile-first, loading / empty / error states, keyboard and screen-reader basics | ✅ | resize to 390 px, Tab through the page |
| G1 Redis pub/sub across 2 instances | ✅ | `npm run scaleout` |
| G2 innings summary with exactly 3 highlights | ✅ | end of an innings |
| Bonus: wicket notification, PWA offline scorecard, voice ask | ✅ | bell icon, go offline, mic in Ask |

---

## What it does

- **Live scoreboard** — runs, wickets, overs (legal balls only), run rate, this-over strip.
- **Ball-by-ball feed** — every delivery with batter, bowler, running score and one line of commentary.
- **Never misses a ball** — drop your connection, come back, and every delivery you missed is replayed in order.
- **Predictions** — guess the runs bucket for the next over. 10 points exact, 3 for the neighbouring bucket. Locked when the over starts, one per fan per over, live leaderboard.
- **Fan chat** — realtime, 5 messages per 10 seconds, abuse blocked by AI moderation (HTTP 422).
- **Ask the match** — "who is the top scorer?" answered from stored data, or an honest refusal if the data can't answer.
- **AI innings summary** — 2 sentences plus exactly 3 highlights when an innings ends.

---

## API contract

Auth is `Authorization: Bearer <token>`.

| Endpoint | What it returns |
|---|---|
| `GET /api/health` | `{"status":"ok"}` |
| `POST /api/auth/signup` `{email,password,name}` | `{token, user}` |
| `POST /api/auth/login` `{email,password}` | `{token, user}` |
| `GET /api/matches` | all matches with the live score |
| `GET /api/matches/:id/balls?since=<seq>` | `{balls:[...]}` — every ball after `seq`, oldest first |
| `WS /ws?matchId=demo&since=<seq>` | JSON frames with `"type":"ball"` and an increasing `"seq"` |
| `POST /api/matches/:id/predictions` `{innings,over,bucket}` | `201` locked-in pick (bucket `0-5`, `6-10`, `11+`) |
| `GET /api/matches/:id/leaderboard` | ranked fans with points |
| `POST /api/matches/:id/chat` `{text}` | `201` message, `429` rate limit, `422` if moderation blocks it |
| `POST /api/matches/:id/ask` `{question}` | `{answer}` |
| `POST /api/matches/:id/simulate` | admin only (`403` for fans) — bowls one delivery now |

```bash
curl localhost:8080/api/health
curl "localhost:8080/api/matches/demo/balls?since=0"
curl -X POST localhost:8080/api/matches/demo/ask \
  -H 'content-type: application/json' -d '{"question":"who is the top scorer?"}'
```

Full reference: [docs/API.md](docs/API.md).

---

## How the hard parts work

**Reconnecting fans get exactly what they missed.** Every ball is stored with a globally increasing
`seq`. The client remembers the last `seq` it rendered and reconnects with
`/ws?matchId=demo&since=<that seq>`. The server sends the missed balls in order, then goes live — so
a fan can never see a gap or a duplicate.

**The score can never disagree with the feed.** Writing a ball, updating the innings totals, scoring
the over's predictions and awarding points all happen in one database transaction, and only then is
the ball broadcast.

**The AI cannot invent a stat.** Every answer is built from a fact sheet read out of the database.
The model may only phrase it, and its reply is rejected if it contains a number that is not in the
fact sheet — then a deterministic answer is used instead. Off-topic questions get an explicit
refusal, not a guess. Commentary never blocks the feed: a template line goes out immediately and the
AI line replaces it a moment later.

**Scales out.** Two hub instances can share every ball through Redis pub/sub (`REDIS_URL`).

More detail: [ARCHITECTURE.md](ARCHITECTURE.md) — including what breaks first at 100,000 fans.

---

## Verification

```bash
npm test           # 41 tests: unit, API contract, realtime, innings lifecycle, LLM resilience
npm run loadtest   # 50 concurrent fans + a reconnect drill
npm run scaleout   # 2 instances, one Redis bus
```

Measured results:

| Check | Result |
|---|---|
| Test suite | **41/41 pass** |
| 50 clients on the live deployment, 25 s | **0 lost balls, fan-out spread 315 ms max / 51 ms avg** (contract: < 1000 ms) |
| Balls delivered in order | **yes**, strictly increasing `seq` |
| 25 fans dropped mid-match | all recovered, gap-free replay |
| 2 instances via Redis | a ball bowled on A reached 6/6 fans on B |
| Fresh clone | `npm ci` → tests pass → client builds |

---

## Tech stack

Node 20 · Express · `ws` · SQLite (WAL) · React 18 + Vite (plain JavaScript) · bcrypt + JWT ·
optional Gemini / Groq / OpenRouter · no CSS framework, no CDN assets, no TypeScript.

```
server/src    app, routes, auth, schema, store, simulator, ws hub, ai (commentary/ask/summary/moderation)
client/src    React app: scoreboard, ball feed, predictions, chat, ask
server/test   unit, contract, realtime, innings, llm tests
scripts       loadtest, scaleout proof, dev redis
docs          API, DEPLOY, GITHUB (how this repo was pushed), WALKTHROUGH, screenshots
```

---

## AI usage log

Every AI surface is optional and fails soft: with no key, or an exhausted free quota, all of them
still answer from the database. Providers are tried in order: **Gemini → Groq → OpenRouter**.

| Surface | What is sent | Guardrail | Fallback |
|---|---|---|---|
| Ball commentary | one ball's JSON: batter, bowler, runs, wicket, score | reply must contain no number that is absent from the facts; ≤ 160 chars | deterministic template line, already on screen |
| Ask the match | a JSON fact sheet built from stored rows | reply rejected if any number is not in the fact sheet, or `canAnswer:false` | computed answer, or an explicit refusal |
| Chat moderation | the message text only | flagged as abuse → HTTP 422 | local word list |
| Innings summary | innings aggregate + highlight candidates | every number must match the aggregate | template summary |

Models (2026): Gemini `gemini-3.5-flash-lite` (free tier, 15 requests/min), Groq
`openai/gpt-oss-120b`. Model IDs are discovered at runtime from each provider's `/models` endpoint
and retired IDs are skipped automatically — Groq shut down the model this project started on
(`llama-3.3-70b-versatile`, 2026-08-16), which is exactly why nothing is hardcoded.

Free quotas are small, so commentary is paced: at most one call per 6 seconds, and only while a fan
is connected. No API key is ever committed; see `.env.example`.

---

## Deploy

One free web service serves the UI, the API and the WebSocket on the same origin — no CORS, no
proxy, no second deploy. Step by step for Render (free, no credit card): [docs/DEPLOY.md](docs/DEPLOY.md).
`render.yaml` is a working blueprint. Docker: `docker build -t krikbuzz . && docker run -p 8080:8080 krikbuzz`.

## Known limitations

- **Free hosting is ephemeral.** The database resets when the service restarts or wakes from sleep, so accounts and predictions start over — the demo match simply restarts at 0/0. Durable data needs Postgres or a paid disk.
- **Free hosting sleeps** after 15 idle minutes and takes ~1 minute to wake.
- **Free LLM quota is small** (~500 requests/day on Gemini's free tier, ~100 on Groq's). Commentary is paced so the quota lasts a demo day; when it runs out, lines fall back to templates and answers stay correct.
- **Wicket alerts** use the browser Notification API while the app is in the background. True Web Push (VAPID keys, a subscription store) is intentionally out of scope.
- Without an LLM key, AI surfaces use deterministic templates. Same API, same guardrails, less variety.