# Architecture

Krikbuzz Live is one Node process that serves the React app, the JSON API and the WebSocket hub on
the same origin, backed by SQLite. Everything below is what is actually in this repository.

## 1. Process shape

```
                    ┌──────────────────────────────────────────────────┐
   phone / laptop   │  Node 20 · Express (single process, single port) │
        │           │                                                  │
        │  GET /    │  ├── express.static(client/dist)  → React SPA     │
        ├──────────►│  ├── /api/*  → REST (auth, matches, predictions,  │
        │           │  │             chat, ask, health, simulate)      │
        │  WS /ws   │  └── /ws     → WebSocket hub (broadcast + replay) │
        └──────────►│             │                                    │
                    │             ▼                                    │
                    │      SQLite (WAL)  ── users, matches, innings,    │
                    │                       balls, predictions,         │
                    │                       over_results, chat_messages │
                    │             ▲                                    │
                    │   simulator │ one ball every 1.6–2.4 s, forever  │
                    └─────────────┼────────────────────────────────────┘
                                  │
                     optional:  Redis pub/sub  ◄──►  other instances (G1)
                     optional:  Gemini / Groq / OpenRouter  (AI text)
```

One process means: no CORS, no `ws://` vs `wss://` mismatch, one deploy, one health check. The
client is built by Vite into `client/dist` and served as static files; every non-`/api`, non-`/ws`
path falls back to `index.html` so a refresh on any screen works.

## 2. Data model

| Table | Key columns | Why |
|---|---|---|
| `users` | `id`, `email`, `password_hash`, `role` (`fan`/`admin`) | bcrypt hash, JWT issued on login; role is read from the row on every request |
| `matches` | `id`, `name`, `team_a`, `team_b`, `instance`, `status` | `instance` increments each time the demo match loops |
| `innings` | `match_id`, `instance`, `innings_no`, `runs`, `wickets`, `legal_balls`, `batting_team`, `bowling_team`, `status`, `summary`, `highlights` | the scoreboard reads this row; `legal_balls` counts only legal deliveries |
| `balls` | `seq` (global, increasing), `match_id`, `innings`, `over_no`, `ball_in_over`, `runs`, `runs_bat`, `extras`, `extra_type`, `is_legal`, `wicket`, `wicket_type`, `batter`, `bowler`, `score_runs`, `score_wickets`, `score_overs`, `commentary`, `commentary_source`, `at` | the feed is this table; `seq` is the replay cursor |
| `predictions` | `user_id`, `match_id`, `innings`, `over_no`, `bucket`, `points` | `UNIQUE(user_id, match_id, innings, over_no)` makes a double prediction impossible at the database level |
| `over_results` | `match_id`, `innings`, `over_no`, `runs`, `bucket` | written once when an over closes, so scoring is idempotent |
| `chat_messages` | `match_id`, `user_id`, `name`, `text`, `flagged`, `at` | rate limit and moderation verdict are stored with the message |

Indexes on `balls(match_id, seq)` and `chat_messages(match_id, at)` keep replay and chat reads cheap.

## 3. The single write path

`POST` a ball → one SQLite transaction writes the ball row, updates the innings aggregate, closes
the over if it was the sixth legal ball, scores that over's predictions and awards points. Only after
the transaction commits is the ball broadcast. So the feed and the scoreboard can never disagree,
and a crash mid-ball leaves no half-written over.

## 4. Realtime fan-out and reconnect replay

**Live path:** the simulator broadcasts `{type:"ball", seq, ...}` to every client of that match
through the hub. Measured on the deployed free instance with 50 clients: worst-case spread
**315 ms**, average **51 ms**, zero lost deliveries.

**Reconnect path** (`/ws?matchId=demo&since=122`): the hub reads every ball with `seq > 122` from
SQLite in ascending order, sends them as normal `ball` frames, sends a `{type:"caught_up"}` style
marker, then attaches the socket to the live broadcast. Because the cursor is a monotonic `seq`, no
ball can be skipped or sent twice. Clients also call `GET /api/matches/:id/balls?since=N` as a REST
fallback, so replay works even when the socket cannot be established.

## 5. Predictions lifecycle

An over is `predictable` while it is the *next* over and the current over is still in progress. The
lock is decided server-side inside the write transaction, not by the client, so a modified client
cannot post a pick for an over that has started (`409 locked`). One pick per fan per over is a
unique index. Scoring: 10 points for the exact bucket, 3 for an adjacent bucket (`0-5` ↔ `6-10` ↔
`11+`), 0 otherwise; the leaderboard is a `SUM(points)` query, so it is always consistent with the
scored overs.

## 6. AI, and how invented stats are impossible

1. Facts are assembled from the database (never from the question).
2. The model is asked to phrase them and to return `canAnswer:false` when it cannot.
3. The reply is scanned: every number it contains must appear in the facts, otherwise the reply is
   discarded.
4. On any failure — no key, retired model, timeout, rate limit, guardrail rejection — a
   deterministic answer computed from the same facts is returned.

Commentary is two-stage on purpose: a template line is written and broadcast within milliseconds,
then the model upgrades it in the background. The feed never waits on a provider. Free quotas are
small, so calls are paced (one per 6 s) and skipped entirely when no fan is connected.

Providers are tried in a chain (Gemini → Groq → OpenRouter). Each provider's model list is fetched at
runtime and ranked, and a model that answers `model_not_found` is removed from the list — necessary,
because Groq shut down `llama-3.3-70b-versatile` on 2026-08-16 and a hardcoded ID would have broken
the app.

## 7. Scaling out (G1)

The hub publishes through a bus interface with two implementations: in-memory (single instance) and
Redis pub/sub (`REDIS_URL`). With Redis, every instance receives every ball and forwards it to its
own local sockets, so clients can be spread across instances behind a plain load balancer — no
sticky sessions, because each client either gets the live broadcast or replays from `seq`.
`npm run scaleout` starts two instances on one Redis and proves a ball bowled on A reaches clients
attached to B.

## 8. What breaks first at 100,000 fans

1. **Sockets per process.** ~10k WebSocket connections per Node process is the practical ceiling
   before memory and event-loop latency suffer. Fix: many instances behind a load balancer, with the
   Redis bus already in place.
2. **Broadcast fan-out cost.** Every ball is serialised and written to N sockets; at 100k fans that
   is 100k writes per ball every ~2 s. Fix: shard matches across instance groups, send pre-serialised
   frames once per instance instead of per socket, and use a compact binary or short-key payload.
3. **SQLite's single writer.** One writer, one file. Fix: Postgres with a connection pool, ball
   inserts in batches, and read replicas for scorecard/leaderboard queries.
4. **Chat and rate limiting.** Per-instance counters break with several instances. Fix: shared
   counters in Redis (`INCR` + expiry) instead of in-process maps.
5. **AI quota long before that.** Free tiers are hundreds of requests per day. Fix: pace, cache by
   ball signature, and only upgrade lines for fans who are actually connected — which is what this
   build already does.

## 9. Testing strategy

- **Unit** — cricket maths (strike rotation, over completion, run rate, bucket adjacent scoring).
- **Contract** — every endpoint in the brief, including 401/403/409/422/429 branches.
- **Realtime** — two clients, ball fan-out, and a reconnect that must replay in order with no gaps.
- **Innings lifecycle** — innings transition, summary and exactly three highlights.
- **LLM resilience** — a mocked provider that returns `model_not_found`, 429 and network errors,
  proving the app degrades to deterministic answers instead of failing.

---

## Trade-offs

- **SQLite instead of Postgres.** Zero setup, and one transaction can write the ball, the aggregate,
  the over result and the points together. Cost: a single writer and no network replicas — the first
  thing to replace at scale.
- **One service, one origin.** API, WebSocket and the built React app ship together, so there is no
  CORS, no TLS mismatch on the socket, and one deploy to keep healthy. Cost: a frontend-only change
  still redeploys the server.
- **Template line first, AI second.** The feed never waits on a provider, so a slow or dead model
  costs nothing but flavour. Cost: two sources of truth for one sentence.
- **Paced AI on free quota.** Commentary is throttled and pauses when nobody is watching, so a free
  key survives a demo day. Cost: not every ball gets an AI upgrade — correctness never depends on it.
- **Server-side locks, client-side optimism.** The UI disables the predict button early, but the
  authoritative decision is a unique index plus a check inside the write transaction.
- **No Redis required to run.** The in-memory bus is the default so the project runs with `npm i &&
  npm start`; Redis is opt-in for scale-out, at the cost of two code paths to test.