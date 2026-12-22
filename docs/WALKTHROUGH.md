# Walkthrough notes

A 6–8 minute demo script, plus deep answers to the three questions the reviewers
said they will ask.

---

## Demo script (what to click, in order)

1. **Open the live URL on a phone.** Score is moving, the connection pill is `LIVE`.
   Point out the tab title of the feed: each row is one delivery with runs, batter,
   bowler, running score, and one line of commentary.
2. **Wrong-answer guardrail.** Ask tab → "who is the top scorer?" → grounded answer.
   Then type "what will the weather be in Rajkot tomorrow?" → explicit refusal.
   Say: *the model is only allowed to phrase numbers that came out of SQL; if a
   number isn't in the fact sheet the answer is thrown away.*
3. **Predictions.** Predict tab → pick a bucket for the next over → the card locks.
   Wait for the over to finish → points appear (10 exact / 3 neighbour) and the
   leaderboard re-ranks.
4. **Chat.** Send a message, then a second one quickly, then an abusive one.
   → 429 on the burst, **422 blocked** with a reason on the abuse.
5. **Resilience.** Turn on airplane mode for 10 seconds (or DevTools → Offline).
   Banner goes offline, socket drops. Turn it back on: "Back online — caught you up
   on N missed balls", and the feed continues with **no gap in `seq`**. Scroll to
   show the sequence numbers are contiguous across the outage.
6. **Roles.** `admin@krikbuzz.test` can `POST /simulate`; a fan gets 403. Show it in
   the terminal with two curls.
7. **Engineering proof.** Terminal: `npm test` (35/35), then
   `node scripts/loadtest.js --clients 50`, then `node scripts/verify-scaleout.js`
   (2 instances through Redis).

---

## Q1 — "How does a reconnecting fan get the missed balls?"

The cursor is the delivery's `seq`: an `INTEGER PRIMARY KEY AUTOINCREMENT` in the
`balls` table, so it is unique and monotonically increasing for the lifetime of the
database — across overs, innings, the demo loop and process restarts.

**Client side** (`client/src/lib/useMatchStream.js`)
- every rendered ball updates `lastSeq`, which is also written to
  `localStorage['krikbuzz.lastSeq.demo']`, so a full page reload resumes too;
- on close it reconnects with exponential backoff (0.5 → 0.8 → 1.5 → 2.5 → 4s),
  immediately on `online` events, and always with `&since=<lastSeq>`;
- the socket also pings every 25s; the server pings every 30s and reaps sockets
  that stop ponging, which is what makes a phone that lost signal show up as
  "reconnecting" instead of a silent zombie.

**Server side** (`server/src/ws/hub.js`)

```js
client.replaying = true;                       // 1. attach to fan-out in buffering mode
send({ type: 'hello', since });
const missed = getBallsSince(matchId, since);   // 2. SELECT ... WHERE seq > ? ORDER BY seq
for (const ball of missed) send({ ...ball, replay: true });
send({ type: 'replay_complete', count: missed.length });
client.replaying = false;                       // 3. go live
for (const evt of client.buffer) deliver(evt);  //    flush, dropping seq <= lastSent
```

Two race conditions are handled explicitly:

- **A ball published while history is being read.** The socket is already attached
  to the fan-out, but in buffering mode, so the frame is kept rather than lost.
- **A ball that is both replayed and buffered.** `deliver()` drops any ball whose
  `seq <= client.lastSeq`, so it is sent exactly once.

Ordering is guaranteed by reading history `ORDER BY seq ASC` and only then
flushing the buffer, which only contains *newer* balls.

A fan who is offline for an hour still lands exactly where they left off; only the
rendered window is capped (150 balls) to keep the DOM small.

**Evidence:** `server/test/realtime.test.js` ("reconnecting client receives only
the balls it missed, then live ones"), and the load-test reconnect drill: 25 of 50
clients dropped for 3s → `missing balls: 0`, `duplicate balls: 0`.

---

## Q2 — "How do you stop the AI from inventing stats?"

The AI is never a source of truth; it is a **phraser over a fact sheet**.

1. **Whitelisted facts.** `matchFacts()` builds a JSON object from SQL with exactly
   the fields we allow: score, innings, top batters, bowlers, boundaries, last ball,
   leaderboard, derived values. The prompt sees nothing else — no ball log, no free
   text the fan typed.
2. **Deterministic answer first.** For Ask-the-match, a rules engine
   (`server/src/services/ai/ask.js`) can answer score, top scorer, best bowler, run
   rate, boundaries, last ball, balls remaining, wickets, prediction leader, this
   over and who is ahead — all computed from rows. If the LLM is absent, slow, or
   rejected, this is the answer. The fan still gets a correct number.
3. **Numeric validation of model output** (`server/src/services/ai/guardrails.js`):

   ```js
   const { numbers, strings } = allowedNumbers(facts);   // every numeric leaf + "16.4"
   for (const tok of text.match(/\d+(?:\.\d+)?/g) || [])
     if (!strings.has(tok) && !numbers.has(Number(tok))) return false;   // reject
   ```

   So "Rathod has 41 off 31" is discarded the moment `31` is not in the facts; the
   deterministic sentence is returned instead. Commentary and the innings summary
   use the same validator.
4. **Refusal as a first-class answer.** No matching intent and no grounded model
   output → `"I can only answer from this match's stored data, and I don't have
   that."` with `grounded: false`, which the UI renders as a "Not in the data" card.
   There is no "I think" path.
5. **Structural guardrails.** `looksLikeRefusalOrLeak()` rejects prompt leakage,
   "as an AI", empty strings and JSON fragments; commentary is capped at 160 chars
   and must be one line; the model is asked for JSON with `canAnswer: false` when
   the fact sheet cannot answer, and that path returns the refusal text — never a
   guess.

The UI makes the provenance visible: every answer is badged **AI · grounded**,
**From match data**, or **Not in the data**. Commentary lines are badged **AI** only
after the model's version passed the check; until then the template line stands.

**Believable failure, handled:** give the model the exact fact sheet but ask
"how many runs will they finish on?" — the projected total is not in the facts, so
the answer is rejected and the fan sees the refusal instead of a fabricated
projection.

---

## Q3 — "What breaks first at 100,000 fans?"

Measured here: 50 sockets, p95 11 ms, fan-out spread 6 ms, zero gaps. Extrapolating
honestly, in order:

**1. WebSocket fan-out CPU (≈10–20k sockets per 2-vCPU box).**
Each ball currently costs one `JSON.stringify` per socket plus N `send` calls.
It breaks as `bufferedAmount` grows and the event loop saturates.
Fix: serialise the ball frame **once per ball** and reuse the string for every
socket; skip sockets over a `bufferedAmount` watermark (they recover via replay
instead of slowing everyone); move the hub to `uWebSockets.js` or a Go sidecar;
shard by match, since a match's fan base is naturally bounded.

**2. The backplane, once chat is in the mix.**
Balls are 1 message/2s — trivial. Chat at 100k fans is a fan-out per message times a
write per message. Fix: rooms (per-stand chat), Redis Streams/NATS with consumer
groups instead of plain pub/sub, per-room shard keys, and sampling "hot" messages
(e.g. only broadcast every Nth cheer) for very large rooms.

**3. Database write throughput.**
SQLite serialises writers to one process, so chat writes and ball writes queue
behind each other. Fix: Postgres (the queries are flat, no migrations pain),
batch the per-over prediction scoring, batch chat inserts, and read replicas for
the `/balls` replay.

**4. Replay cost after a long outage.**
A fan returning after an hour wants thousands of balls; a thousand fans doing that
at once is a read storm. Fix: cap the replay window, send a compressed
"scores-only" digest for old history, serve history from a CDN-cached snapshot,
and rate-limit catch-up per IP.

**5. Sockets themselves.**
100k FDs and ~50–80 KB heap per connection, plus an L4 load balancer that must not
buffer or time out long-lived upgrades. Fix: `ulimit -n`, `SO_REUSEPORT`, several
instances behind an L4 LB with long idle timeouts, per-IP connection caps, and TLS
terminated once in front.

**What does not change:** `seq` ordering, the single transactional write path, the
replay algorithm and the AI guardrails are properties of the data model, not of the
deployment. The fix list above is all horizontal scale, not redesign.

---

## Likely follow-ups, and the short answers

- *Why SQLite?* Zero-config and free-tier friendly; every write is one
  transaction; the query layer is flat SQL that ports to Postgres directly. The
  scale-out proof already runs two processes on one file.
- *Why not Socket.IO?* The contract asks for `/ws?matchId&since`; raw `ws` keeps
  the replay/ordering logic explicit and the dependency surface tiny. Socket.IO
  would replay nothing for us — the replay code is ours either way.
- *Why is commentary two-stage?* Because a fan must never wait on a model. The
  template line is written and broadcast in the same tick as the ball; the AI line
  arrives as a separate `commentary` frame and replaces it in place.
- *How do you know the scoreboard is right?* The contract test recomputes runs,
  wickets, legal balls, overs string and run rate from the raw `balls` rows and
  asserts they equal `/api/matches/:id/scorecard`.
- *What if two instances boot together?* Seeding and schema creation are
  idempotent and retry on `SQLITE_BUSY`; the admin seed tolerates a unique-key race.
