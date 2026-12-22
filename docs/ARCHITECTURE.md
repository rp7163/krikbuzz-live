# Architecture

## 1. Process shape

One Node process serves three things on a single port:

1. `express` — the JSON API (`/api/*`)
2. `ws` — the WebSocket hub (`/ws?matchId=&since=`)
3. `express.static` — the built React client (`client/dist`)

Plus two background actors inside the same process:

- the **ball simulator** for match `demo` (`server/src/services/simulator.js`)
- the **AI workers** — fire-and-forget calls that enrich already-delivered balls

This is deliberate. A single origin means the browser connects to
`wss://host/ws` with no CORS, no proxy and no second deploy. Scaling out is a
matter of starting the same image N times and pointing them at a shared bus +
database (§7).

## 2. Data model

```
users        id · email(unq) · password_hash · name · role(fan|admin) · created_at
matches      id · name · team_a · team_b · venue · status · instance
innings      id · match_id · instance · innings_no · batting/bowling_team
             runs · wickets · legal_balls · extras · status · summary · highlights
balls        seq(PK, AUTOINCREMENT) · match_id · instance · innings · over_no
             delivery_no · ball_no · runs_bat · extras · extra_type · is_legal
             wicket · wicket_type · batter · bowler · runs_total
             score_runs · score_wickets · score_legal_balls · commentary · created_at
predictions  id · match_id · instance · innings · over_no · user_id · bucket · points
             UNIQUE(match_id, instance, innings, over_no, user_id)
chat_messages id · match_id · user_id · name · text · blocked · created_at
over_results id · match_id · instance · innings · over_no · runs · bucket
```

Three deliberate choices:

**`seq` is `INTEGER PRIMARY KEY AUTOINCREMENT`.** SQLite never reuses that value,
so it is globally monotonic across innings, matches and process restarts. The
replay cursor is therefore a single integer and `WHERE seq > ?` is an index seek
(`idx_balls_match_seq`).

**The score is denormalised onto every ball.** `score_runs / score_wickets /
score_legal_balls` are the running totals *including* that ball. A client that
receives only the live frames can render a correct scoreboard without a second
request, and the replay path is trivially ordered.

**`instance` exists because the demo loops.** When the second innings ends the
match restarts with `matches.instance + 1` and fresh innings rows, while `balls`
keeps every delivery ever bowled. Predictions and scorecards scope to the current
instance, history and replay never do.

## 3. The single write path

`recordBall()` (`server/src/services/store.js`) is wrapped in one transaction:

```
BEGIN
  read live innings (runs, wickets, legal_balls)
  derive over_no = floor(legal_balls/6)+1, ball_no = legal_balls%6+1
  insert ball (with post-delivery running score)
  UPDATE innings SET runs, wickets, legal_balls
  if legal ball and legal_balls % 6 == 0:            -- over finished
      sum the over, insert over_results
      UPDATE predictions SET points = score(...)     -- 10 exact / 3 neighbour / 0
  if legal_balls >= 120 or wickets >= 10:            -- innings finished
      UPDATE innings SET status='complete'
COMMIT
```

Only after `COMMIT` does the simulator publish the ball. Consequences:

- a ball can never appear in the feed whose headline score disagrees with the aggregate;
- predictions are scored exactly once (the `points IS NULL` filter inside the same transaction);
- a crash between two balls loses nothing — the state is the database.

## 4. Realtime fan-out and reconnect replay

### Live path

```
simulator tick → recordBall() → bus.publish({ball}) → every hub instance →
for each socket subscribed to that matchId → ws.send(JSON.stringify(ballFields))
```

The ball frame is flattened so the contract holds literally: `{"type":"ball",
"seq":123, "runs":4, "score":{...}, ...}`.

### Reconnect path (`/ws?matchId=demo&since=122`)

```
on connection:
  client.replaying = true                 # 1. buffer live events immediately
  send {type:"hello"}
  history = SELECT * FROM balls WHERE match_id=? AND seq>? ORDER BY seq
  for ball in history: send(ball, replay=true); lastSeq = max(lastSeq, seq)
  send {type:"replay_complete", count}
  client.replaying = false
  for evt in buffer: deliver(evt)         # 2. flush with seq>lastSeq dedupe
```

Why the buffer matters: between "read `since`" and "finish sending history" a new
ball can be published. If the socket were attached to the fan-out first, that ball
would arrive *before* older history (out of order); if it were attached last, it
would be lost. Buffering closes the race in both directions; the `seq > lastSent`
filter removes the duplicate if the same ball is both replayed and buffered.

The client mirrors this: it stores the last rendered `seq` in
`localStorage` (`krikbuzz.lastSeq.demo`), reconnects with exponential backoff
(0.5 → 0.8 → 1.5 → 2.5 → 4s), and exposes the count of replayed balls as a toast:
*"Back online — caught you up on 4 missed balls."*

Heartbeat: the hub pings every 30s and terminates sockets that did not pong, so a
phone that lost signal is reaped instead of lingering as a zombie — which is what
makes the client's reconnect+replay path the normal recovery route.

## 5. Predictions lifecycle

```
                       over N starts          over N ends
  ...  ─────────────────────┬──────────────────────┬──────────────▶ time
       [ open for over N ]  │   [ locked ]          │  points awarded
```

- `GET /api/matches/:id/predictions` returns the **open** over: the current over if
  its first ball has not been bowled, otherwise the next one. It also returns the
  fan's pick for that over and their most recent pick (so the card still says what
  you chose after the over has begun).
- `POST` validates: bucket ∈ {0-5, 6-10, 11+}, `innings` is the live innings, `over`
  equals the open over, and no ball exists yet for that over → otherwise 409
  `locked` / `too_early` / `duplicate`.
- Scoring happens inside the over-completion branch of `recordBall()`:
  `10` exact bucket, `3` adjacent bucket (`0-5 ↔ 6-10 ↔ 11+`), `0` otherwise.
- The leaderboard is a `GROUP BY user_id` over scored predictions, including fans
  whose picks are still pending (so the board is never empty mid-over).

## 6. AI, and how hallucinated stats are impossible

Four AI surfaces: commentary, Ask-the-match, innings summary, moderation. All four
follow the same contract — **the model may only phrase facts we supply, and its
output is re-validated before use.**

### Grounding pipeline (commentary / summary / ask)

```
1. build a fact sheet from SQL           (only whitelisted fields leave the DB)
2. ask the model for text/JSON           (temperature ~0.7, short timeout)
3. extract every number from the output  /\d+(?:\.\d+)?/g
4. allowed = every numeric leaf of the fact sheet (plus string forms like "16.4")
5. if any number ∉ allowed → reject the output
6. else accept (commentary: broadcast as an upgrade; ask: return to the fan)
```

Example, Ask-the-match:

```
fact sheet   { score:{runs:142,wickets:3,overs:"16.4"}, top:{name:"A. Rathod",runs:41,balls:28} }
model says   "A. Rathod is on 41 off 28, Gujarat 142/3 after 16.4 overs."   → every number allowed → ✅
model says   "A. Rathod has 41 off 31 balls."                               → 31 not in facts → ❌ rejected
```

When the model is missing, slow or rejected, the **rules engine answers instead**
(`server/src/services/ai/ask.js`): intents for score, top scorer, best bowler, run
rate, boundaries, last ball, balls remaining, wickets, prediction leader, this over,
who is ahead. Numbers there are computed from SQL, so they cannot be invented. If
no intent matches, the answer is an explicit refusal: *"I can only answer from this
match's stored data, and I don't have that."*

### Non-blocking commentary (M6a)

```
recordBall() → hub.broadcast(ball)          # latency-critical, ~2ms
             → setCommentary(template)      # written synchronously, source="rules"
             → requestCommentary(ball)      # fire-and-forget LLM
                  ... later ...
                  UPDATE balls SET commentary=?, source='ai' WHERE seq=?
                  hub.broadcast({type:"commentary", seq, text})   # replaces the line in place
```

The feed therefore never waits on a network call to Google or Groq — the worst case
is that the template line stays. A test asserts this shape (commentary frames are
opt-in upgrades, never prerequisites for ball delivery).

### Moderation (M5)

Layer 1 (synchronous, always on): slur/abuse lexicon with leetspeak and
word-boundary handling, targeted-insult pattern, links, shouting, character spam,
length. Layer 2 (optional, 1.2s timeout): LLM toxicity classifier. Layer 2
**fails open** — layer 1 already caught unambiguous abuse, so a provider outage
must not silence the chat. Blocked messages are persisted with `blocked=1` for
audit, never broadcast, never counted toward the rate limit, and returned as
**HTTP 422**.

## 7. Scaling out (G1)

```
       ┌─ instance A ─┐   publish    ┌──────────────┐
fans ──│ hub + api    │─────────────▶│ Redis pub/sub│
fans ──│ hub + api    │◀─────────────│  (1 channel) │
       └─ instance B ─┘  subscribe   └──────────────┘
              │  both read/write the same database
```

`server/src/ws/pubsub.js` ships a **dependency-free RESP client** (~120 lines)
instead of pulling in `redis`: two sockets per instance (one publisher, one
subscriber), auto-reconnect, and the same interface as the in-memory bus. Set
`REDIS_URL` and every instance fans out identically; unset it and the single
process is its own bus.

`npm run scaleout` starts the bundled `scripts/dev-redis.js`, two app instances
(`:8081`, `:8082`), 6 sockets on each, bowls a ball on A and asserts 6/6 + 6/6
delivery. Run locally, no Redis install needed.

## 8. What breaks first at 100,000 fans

Measured locally: 50 sockets, p95 delivery 11ms, fan-out spread 6ms. Extrapolating
with a single-process hub on 2 vCPU, the order of failure is:

**1. Fan-out CPU and syscalls (first, around 10–20k sockets per box).**
Each ball is one `JSON.stringify` + N `ws.send` calls. Fix: build the ball frame
**once per ball**, not per socket (currently per socket), then
`WebSocket.prototype.send` on a shared payload; move the hub to `uWebSockets.js`
or a Go/Rust sidecar; batch per event-loop tick. Also stop sending frames to
sockets whose `bufferedAmount` is above a watermark — a slow phone should skip and
recover via replay, not apply back-pressure to the whole fan-out.

**2. The pub/sub backplane.** One ball × 100k fans is fine (1 message on the bus),
but chat at 100k fans is not: every chat message is a fan-out too. Fix: sample or
shard chat (per-stand rooms) and move chat to a separate channel hierarchy; use
Redis streams or NATS for at-least-once delivery with consumer groups.

**3. Database writes.** Only ~1 write/ball here, but chat is the real write load,
and SQLite serialises writers to one process. Fix: Postgres (the queries are
already flat) with `predictions` scoring batched per over, chat writes batched, and
read replicas for `/balls` replay.

**4. Replay cost after a big outage.** A fan who returns after an hour asks for
thousands of balls. Fix: cap the replay window (`LIMIT`), send a compact
`scores_only` digest for old history, keep the full ball-by-ball window small, and
serve history from a CDN-cached snapshot rather than SQLite.

**5. Memory and file descriptors.** 100k sockets ≈ 100k FDs, ~50–80 KB of heap
each. Fix: raise `ulimit`, `SO_REUSEPORT` across processes, several instances
behind an L4 load balancer that does *not* buffer (WS needs long-lived
connections), and a per-IP connection cap for abuse.

What stays correct at any scale: sequencing, the single transactional write, replay
ordering, and grounded AI — they are properties of the data model, not the deployment.

## 9. Testing strategy

| Layer | File | What it proves |
|---|---|---|
| Domain units | `server/test/unit.test.js` | overs/run rate/bucket/scoring math, guardrail rejections, moderation rules |
| Contract | `server/test/api.test.js` | every required endpoint, 401/403/404/409/422/429, role escalation blocked, scorecard equals the ball rows |
| Realtime | `server/test/realtime.test.js` | history ordering, reconnect gap-freedom, 10-fan fan-out, <1s latency, chat push, over events |
| Innings lifecycle | `server/test/innings.test.js` | innings closes → summary + 3 highlights → teams swap → demo loop restarts with increasing seq |
| Load | `scripts/loadtest.js` | 50 concurrent fans + a reconnect drill with zero missing/duplicate balls |
| Scale-out | `scripts/verify-scaleout.js` | cross-instance delivery through the Redis bus |

Tests run in-process against a temporary SQLite file with the simulator paused and
`LLM_PROVIDER=none`, so they are deterministic and make no network calls.
