# API reference

Base URL: `http://localhost:8080` (or your deployed origin).
All responses are JSON. Auth is `Authorization: Bearer <token>`.

Error shape:

```json
{ "error": "code", "message": "human readable", "reason": "optional detail" }
```

| Status | `error` values | Meaning |
|---|---|---|
| 400 | `validation` | missing/invalid field |
| 401 | `unauthorized` | missing/invalid token |
| 403 | `forbidden` | valid token, wrong role |
| 404 | `not_found` | unknown match or route |
| 409 | `duplicate`, `locked`, `too_early`, `innings_closed` | prediction rules |
| 422 | `blocked_message` | AI moderation rejected the chat message |
| 429 | `rate_limited` | 5 chat messages / 10s exceeded |

---

## Health

```bash
curl localhost:8080/api/health
# {"status":"ok"}

curl localhost:8080/api/health/details
# {"status":"ok","llm":true,"bus":"memory","ws":{"connections":3,"byMatch":{"demo":3}},"sim":true,"uptimeSec":312}
```

## Auth

```bash
curl -X POST localhost:8080/api/auth/signup \
  -H 'content-type: application/json' \
  -d '{"email":"riya@example.com","password":"password123","name":"Riya"}'
# 201 {"token":"eyJ...","user":{"id":"...","email":"...","name":"Riya","role":"fan","createdAt":"..."}}

curl -X POST localhost:8080/api/auth/login \
  -H 'content-type: application/json' \
  -d '{"email":"riya@example.com","password":"password123"}'

curl localhost:8080/api/auth/me -H "Authorization: Bearer $TOKEN"
```

Notes
- Passwords: ≥ 8 characters, bcrypt (cost 10). Tokens: JWT, 7-day TTL.
- `role` is assigned by the server: emails in `ADMIN_EMAILS` become `admin`,
  everyone else `fan`. A `role` field in the request body is ignored.
- Errors: `409 email_taken`, `401 invalid_credentials`, `400 validation`.

## Matches

```bash
curl localhost:8080/api/matches
curl localhost:8080/api/matches/demo
curl localhost:8080/api/matches/demo/scorecard
curl localhost:8080/api/matches/demo/last-ball
curl localhost:8080/api/matches/demo/summary      # latest AI innings summary + highlights
```

`GET /api/matches` includes a live `score` object and the innings list for each match.

```json
{
  "matches": [{
    "id": "demo",
    "name": "Gujarat Titans vs Rajasthan Royals — Krikbuzz Live Demo",
    "teamA": "Gujarat Titans", "teamB": "Rajasthan Royals", "status": "live", "instance": 1,
    "score": { "innings":1, "runs":46, "wickets":0, "legalBalls":37, "overs":"6.1",
               "runRate":7.46, "battingTeam":"Gujarat Titans", "bowlingTeam":"Rajasthan Royals",
               "thisOverRuns":2 },
    "innings": [ ... ],
    "lastSeq": 83
  }]
}
```

## Balls (replay)

```bash
curl 'localhost:8080/api/matches/demo/balls?since=0'      # everything, oldest first
curl 'localhost:8080/api/matches/demo/balls?since=83'     # only seq > 83
```

```json
{
  "balls": [{
    "type": "ball", "seq": 84, "matchId": "demo", "innings": 1,
    "over": 7, "delivery": 1, "ball": 1,
    "runs": 4, "runsBat": 4, "extras": 0, "extraType": null,
    "isLegal": true, "wicket": false, "wicketType": null,
    "batter": "A. Rathod", "bowler": "S. Ashwin",
    "score": { "runs": 46, "wickets": 0, "legalBalls": 37, "overs": "6.1", "runRate": 7.46 },
    "commentary": "FOUR! A. Rathod finds the gap off S. Ashwin. 46/0 (6.1).",
    "commentarySource": "rules",
    "at": "2026-12-21T12:04:31.512Z"
  }],
  "since": 83, "lastSeq": 84, "matchId": "demo"
}
```

`seq` is globally increasing and never reused, so it is safe as a permanent cursor.
Optional `&limit=` (default 2000, max 5000).

## WebSocket

```
ws://localhost:8080/ws?matchId=demo&since=83
wss://<your-host>/ws?matchId=demo&since=83
```

Frames:

| `type` | Payload | When |
|---|---|---|
| `hello` | `{matchId, since, serverTime}` | immediately on connect |
| `ball` | the ball object above, plus `"replay": true` for history | every delivery |
| `replay_complete` | `{lastSeq, count}` | after catch-up history, before live frames |
| `commentary` | `{seq, text, source}` | AI line replaces the template for that ball |
| `over_complete` | `{innings, over, runs, bucket, predictionsScored}` | over finished + predictions scored |
| `innings_complete` | `{innings, runs, wickets, overs}` | innings ended |
| `innings_summary` | `{innings, summary, highlights[3]}` | AI summary ready |
| `innings_start` / `match_start` | innings/target or new instance | demo loop transitions |
| `chat` | `{message:{id,userId,name,text,at}}` | someone posted |
| `pong` | `{t}` | reply to a client `{"type":"ping"}` |

Reconnect contract: remember the last `seq` you rendered, reconnect with
`&since=<that seq>`, and the server sends every missed ball in order before live
ones. Duplicates are impossible (server-side dedupe) and gaps are impossible
(history is read from the same table the writer commits to).

```js
const ws = new WebSocket(`wss://${location.host}/ws?matchId=demo&since=${lastSeq}`);
ws.onmessage = (e) => {
  const msg = JSON.parse(e.data);
  if (msg.type === 'ball') lastSeq = msg.seq;
};
```

## Predictions

```bash
curl localhost:8080/api/matches/demo/predictions -H "Authorization: Bearer $TOKEN"
```

```json
{
  "innings": 1, "over": 8, "currentOver": 7, "locked": false,
  "buckets": ["0-5","6-10","11+"],
  "prediction": null,
  "lastPrediction": { "id": 12, "bucket": "6-10", "over": 7, "innings": 1, "points": 10 },
  "entries": [{ "name": "Riya", "bucket": "6-10", "points": null }]
}
```

`over` is the **open** over: the current over until its first ball is bowled, then
the next one. `locked` is true when the innings is finishing.

```bash
curl -X POST localhost:8080/api/matches/demo/predictions \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"innings":1,"over":8,"bucket":"6-10"}'
# 201 {"prediction":{"id":13,"innings":1,"over":8,"bucket":"6-10","points":null},"message":"Prediction locked in"}
```

Rules: one prediction per fan per over (409 `duplicate`), locked the moment the
over's first ball exists (409 `locked`), only the open over is accepted (409
`too_early`). Scoring after the over: **10** exact bucket, **3** neighbouring
bucket, **0** otherwise.

```bash
curl localhost:8080/api/matches/demo/leaderboard
```

```json
{
  "leaderboard": [
    { "rank":1, "userId":"…", "name":"Riya", "points":23, "predictions":3,
      "exact":2, "near":1, "missed":0, "pending":0 }
  ],
  "matchId": "demo", "instance": 1, "me": null
}
```

## Chat

```bash
curl localhost:8080/api/matches/demo/chat                     # last 50 messages
curl -X POST localhost:8080/api/matches/demo/chat \
  -H "Authorization: Bearer $TOKEN" -H 'content-type: application/json' \
  -d '{"text":"What a shot!"}'
# 201 {"message":{"id":41,"name":"Riya","text":"What a shot!","at":"..."}}
```

- Realtime: every accepted message is also pushed as a `{"type":"chat"}` frame.
- Rate limit: **5 messages per 10 seconds** per fan per match → `429 rate_limited`.
- AI moderation: abuse, links, shouting, spam → **`422 blocked_message`** with
  `{ "reason": "abuse" | "spam" | "shouting" | "length" }`.
- Auth is optional for reading; posting without a token is attributed to a guest
  (rate limited per IP).

## Ask the match

```bash
curl -X POST localhost:8080/api/matches/demo/ask \
  -H 'content-type: application/json' \
  -d '{"question":"who is the top scorer?"}'
# {"answer":"S. Vaghela is the top scorer with 34 runs from 33 balls.","source":"rules","grounded":true,"llm":false}

curl -X POST localhost:8080/api/matches/demo/ask \
  -H 'content-type: application/json' \
  -d '{"question":"what is the weather in Rajkot tomorrow?"}'
# {"answer":"I can only answer from this match's stored data, and I don't have that. …","grounded":false}
```

`source` is `llm` (model, verified grounded), `rules` (deterministic answer from
SQL) or `refusal`. Every number in an answer is checked against the stored fact
sheet; a model answer containing any unknown number is discarded.

## Admin

```bash
curl -X POST localhost:8080/api/matches/demo/simulate -H "Authorization: Bearer $ADMIN_TOKEN"
# 201 {"ok":true,"ball":{...}}
```

`401` without a token, `403` for a fan, `201` for an admin. The background
simulator keeps running regardless; this endpoint exists so a demo can force a
delivery (and so the role check is testable).
