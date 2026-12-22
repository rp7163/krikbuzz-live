# 🏏 Krikbuzz Live

**A live cricket match centre that stays open all match.** Ball-by-ball feed, sub-second
WebSocket fan-out with gap-free reconnect replay, over-by-over predictions with a live
leaderboard, moderated fan chat, and AI commentary / "Ask the match" that can only say
numbers that exist in the database.

> **Live demo:** `https://<your-service>.onrender.com` ← replace this with your real URL after deploying
> ([docs/DEPLOY.md](docs/DEPLOY.md), 5 minutes, free tier, no credit card).
> **Always-live match id:** `demo` (a new ball every ~2s, loops forever).

| Live feed | Predictions | Chat + moderation |
|---|---|---|
| ![live](docs/screenshots/live-feed.png) | ![predict](docs/screenshots/predictions.png) | ![chat](docs/screenshots/chat-moderation.png) |

| Ask the match | Offline | Reconnect replay |
|---|---|---|
| ![ask](docs/screenshots/ask-the-match.png) | ![offline](docs/screenshots/offline-state.png) | ![reconnect](docs/screenshots/reconnect-replay.png) |

<sub>Desktop layout: [docs/screenshots/desktop.png](docs/screenshots/desktop.png)</sub>

---

## Quick start (local)

```bash
npm install          # server deps (+ client deps via postinstall)
npm run build        # build the React client into client/dist
npm start            # http://localhost:8080  — API + WebSocket + UI, one process
```

No database to provision, no API key required. Open <http://localhost:8080>, you'll be
watching the demo match within two seconds.

```bash
npm test             # 35 unit + contract + realtime + innings tests (node:test)
npm run loadtest     # 50 concurrent fans, latency + reconnect drill
npm run scaleout     # 2 hub instances sharing balls over Redis pub/sub
```

**Dev mode** (hot reload): `npm run dev:server` in one terminal, `npm run dev:client` in
another (Vite proxies `/api` and `/ws` to :8080).

**Admin account** (seeded at boot): `admin@krikbuzz.test` / `krikbuzz-admin`
(override with `ADMIN_EMAILS` / `ADMIN_PASSWORD`).

### Optional: turn on the LLM

Everything AI-related has a deterministic, data-grounded fallback, so the app is fully
functional with no key. To get model-written commentary and answers:

```bash
# free keys: https://console.groq.com/keys  or  https://aistudio.google.com/app/apikey
export GROQ_API_KEY=gsk_...        # or GEMINI_API_KEY=...
npm start
```

Provider selection is automatic (`groq` → `gemini` → `openrouter`), or force one with
`LLM_PROVIDER=gemini`. The key is used **server-side only** and never reaches the browser.

---

## How the required contract is implemented

| Contract | Status | Where |
|---|---|---|
| `GET /api/health` → `{"status":"ok"}` | ✅ | `server/src/app.js` |
| `POST /api/auth/signup` / `login` → `{token,user}`, Bearer auth | ✅ | `server/src/routes/auth.js` |
| `GET /api/matches` | ✅ | `server/src/routes/api.js` |
| `GET /api/matches/:id/balls?since=<seq>` → `{balls:[...]}` | ✅ | same |
| WebSocket `/ws?matchId=<id>&since=<seq>`, `"type":"ball"`, increasing `"seq"` | ✅ | `server/src/ws/hub.js` |
| `POST /api/matches/:id/predictions` `{innings, over, bucket}` | ✅ | `server/src/routes/api.js` |
| `GET /api/matches/:id/leaderboard` | ✅ | same |
| `POST /api/matches/:id/chat` `{text}` (422 on abuse) | ✅ | same |
| `POST /api/matches/:id/ask` `{question}` → `{answer}` | ✅ | same |
| `POST /api/matches/:id/simulate` (admin only) | ✅ | same |

Full reference with curl examples: [docs/API.md](docs/API.md).

### Requirement coverage

| ID | Requirement | Implementation |
|---|---|---|
| **M1** | Auth + roles enforced server-side | bcrypt hashes, JWT, `requireAuth`/`requireAdmin` middleware; the role is re-read from the DB on every request, and `role` in a signup body is ignored (`server/src/auth.js`) |
| **M2** | Sequenced ball store, scorecard correct to the ball | `balls` table with globally monotonic `seq`; overs advance on legal balls only; run rate = runs ÷ (legalBalls/6) (`server/src/lib/cricket.js`, `server/src/services/store.js`) |
| **M3** | <1s fan-out + reconnect replay in order | `server/src/ws/hub.js` — buffer-while-replaying, history first, dedupe by `seq`; client stores its last seq in `localStorage` |
| **M4** | Predictions locked per over, 10/3 scoring, live leaderboard | `predictions` table with `UNIQUE(match,instance,innings,over,user)`; over completion scores the book inside the same transaction that writes the ball |
| **M5** | Realtime chat, 5 msgs/10s, AI moderation → 422 | DB-backed sliding window; two-layer moderation (lexicon + LLM classifier) |
| **M6a** | One AI line per ball, never blocking the feed | template line written *and broadcast first*, LLM upgrade pushed later as a `commentary` frame |
| **M6b** | Ask the match, grounded, refuses the unknown | rules engine computes every answer from rows; the model is only a phraser and its output is rejected if it contains a number not in the fact sheet |
| **M7** | Mobile-first, loading/empty/error, a11y | responsive single-column layout, skeletons + empty + error states, ARIA tabs with arrow keys, `aria-live` score, skip link, visible focus |
| **G1** | Scale the hub across 2 instances | `server/src/ws/pubsub.js` — dependency-free RESP pub/sub client (real Redis or the bundled dev server). Proven by `npm run scaleout` |
| **G2** | AI innings summary + 3 highlights | `server/src/services/ai/summary.js`, generated off the hot path when an innings ends |
| **Bonus** | Wicket notifications, offline PWA scorecard, voice Ask | `Notification` API on wicket frames while backgrounded, service worker caching the scorecard, `SpeechRecognition` for voice questions |

---

## Architecture

```
                       ┌───────────────────────────────────────┐
   fan (phone)  ──ws──▶ │  WebSocket hub  (/ws?matchId&since)   │
   fan (phone)  ──ws──▶ │  • replay history after `since`       │
   fan (phone)  ──ws──▶ │  • dedupe + order by seq              │──┐
                       └───────────────────────────────────────┘  │ publish
                                    ▲                              ▼
                                    │                   ┌────────────────────┐
   React client ──HTTP──▶ Express API ──────────────────│ pub/sub bus        │
   (Vite build served by the same process)              │ memory | Redis     │
                                    │                   └────────────────────┘
                                    ▼                              ▲
                       ┌────────────────────────┐                  │ publish
                       │ SQLite (WAL)           │        ┌─────────────────────┐
                       │ users / matches /      │◀───────│ ball simulator      │
                       │ innings / balls /      │  write │ (id=demo, 1 ball    │
                       │ predictions / chat     │        │  every 1.6–2.4s)    │
                       └────────────────────────┘        └─────────────────────┘
                                    │
                                    ▼
                       ┌────────────────────────┐
                       │ AI layer (optional)    │  commentary · ask · summary · moderation
                       │ guardrails: numbers    │  every output re-checked against stored facts
                       │ must exist in facts    │
                       └────────────────────────┘
```

**One write path.** A delivery is written, the innings aggregate updated, the over scored and
prediction points awarded inside **one SQLite transaction**, and only then is the ball
published. It is impossible to see a ball whose score disagree with the aggregates.

**Replay is not a re-send.** The hub registers the socket in `replaying` mode, buffers
anything the bus delivers, sends `balls where seq > since` in order, flushes the buffer with
a `seq > lastSent` filter, then goes live. No gap, no duplicate, regardless of ordering.

More detail, including the failure analysis at 100k fans: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md).

---

## Verification (all runnable locally)

**Test suite — 35/35**

```
# unit      11  overs / run rate / buckets / scoring / guardrails / moderation
# contract  15  every endpoint in the problem statement, roles, locking, rate limit, 422
# realtime   6  replay ordering, reconnect, 10-fan fan-out, <1s latency, chat push, over events
# innings    3  innings close → AI summary + 3 highlights → teams swap → demo loop restarts
```

**Load test — 50 concurrent fans**

```
$ node scripts/loadtest.js --clients 50 --seconds 24
balls broadcast during the run : 14
balls delivered per fan        : min 14 / max 14
missing balls (worst fan)      : 0
duplicate balls               : 0
latency p50 / p95 / max (ms)  : 7 / 11 / 21
fan-out spread max (ms)       : 6   (first fan → last fan, same ball)
fans reconnected              : 25
✅ PASS — every ball reached every fan under 1s, replay gap-free
```

**Scale-out — 2 instances, one Redis bus**

```
$ node scripts/verify-scaleout.js
fans on A that received ball 1: 6/6
fans on B that received ball 1: 6/6  ← cross-instance via Redis
✅ PASS — Redis pub/sub fans out across instances
```

---

## Project layout

```
server/src
  app.js              express wiring, /api/health, JSON 404 + error handler
  index.js            http + ws + simulator bootstrap, graceful shutdown
  config.js           every env var in one place
  schema.sql          tables + indexes (users, matches, innings, balls, predictions, chat)
  db.js               SQLite (WAL, busy_timeout, retry-on-busy)
  auth.js             bcrypt, JWT, requireAuth / requireAdmin
  lib/cricket.js      pure domain: overs, run rate, buckets, scoring, wire shape
  routes/             auth.js, api.js
  services/
    store.js          every query; recordBall() is the single transactional write path
    simulator.js      the always-live demo match (strike rotation, wickets, innings loop)
    ai/provider.js    Gemini / Groq / OpenRouter adapter with timeouts and fail-soft
    ai/guardrails.js  numeric grounding checks
    ai/commentary.js  template line now + LLM upgrade later
    ai/ask.js         intent rules + grounded LLM phrasing + refusal
    ai/summary.js     innings summary + exactly 3 highlights
    ai/moderation.js  lexicon now + model classifier, fail-open
  ws/hub.js           replay, dedupe, heartbeat
  ws/pubsub.js        memory | Redis bus (dependency-free RESP client)
client/src            React 18 + Vite, plain JS, one stylesheet, no CDN assets
scripts               loadtest.js, verify-scaleout.js, dev-redis.js
docs                  ARCHITECTURE, API, DEPLOY, WALKTHROUGH
```

## Repository & submission

- **16 conventional commits** (scaffold → db → domain → auth → realtime → simulator → AI →
  tests → client → docs → docker → bug fixes). Don't squash them; commit history is scored.
- Push to GitHub + verify: **[docs/GITHUB.md](docs/GITHUB.md)** — token auth, exact commands,
  what must never be committed, and a troubleshooting table.
- Fresh clone of exactly what is committed was verified: `npm ci` → **35/35 tests** → client builds.

## Deployment

Single service: the Express process serves the API, the WebSocket upgrade and the built
client on one origin, so WSS needs no CORS or proxy gymnastics. `render.yaml` is a working
blueprint for Render's **free** plan (which has no persistent disk, so SQLite restarts empty —
fine for a demo). Step-by-step: [docs/DEPLOY.md](docs/DEPLOY.md).
Docker: `docker build -t krikbuzz . && docker run -p 8080:8080 krikbuzz`.

## Honest limitations

- The demo uses **SQLite** — perfect for one free-tier instance, and the query layer is flat
  enough to port to Postgres; the write path is already a single transaction.
- Free-tier hosts **sleep** (Render: 15 idle minutes, ~1 minute to wake) and offer **no
  persistent disk**, so the SQLite file is wiped on restart — accounts and predictions reset,
  while the demo match simply restarts from 0/0. The simulator is wall-clock-driven and rebuilds
  from the database, so a wake-up never corrupts state.
- **Wicket notifications** use the local Notification API (works while the tab/app is
  backgrounded). True Web Push needs VAPID keys and a subscription store — deliberately out
  of scope, and easy to add later.
- Without an LLM key the AI surfaces fall back to deterministic templates. The guardrails,
  the API shape and the UX are identical either way.
