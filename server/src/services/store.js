import crypto from 'node:crypto';
import { getDb, tx } from '../db.js';
import {
  bucketOf,
  isInningsOver,
  oversOf,
  runRate,
  scorePrediction,
  serializeBall,
} from '../lib/cricket.js';

const now = () => new Date().toISOString();

/* ------------------------------------------------------------------ users */

export function createUser({ email, passwordHash, name, role = 'fan' }) {
  const db = getDb();
  const user = {
    id: crypto.randomUUID(),
    email: email.toLowerCase().trim(),
    password_hash: passwordHash,
    name: name.trim(),
    role,
    created_at: now(),
  };
  db.prepare(
    `INSERT INTO users (id, email, password_hash, name, role, created_at)
     VALUES (@id, @email, @password_hash, @name, @role, @created_at)`
  ).run(user);
  return publicUser(user);
}

export function findUserByEmail(email) {
  return getDb().prepare('SELECT * FROM users WHERE email = ?').get(String(email).toLowerCase().trim());
}

export function findUserById(id) {
  const row = getDb().prepare('SELECT * FROM users WHERE id = ?').get(id);
  return row ? publicUser(row) : null;
}

export const publicUser = (u) =>
  u && { id: u.id, email: u.email, name: u.name, role: u.role, createdAt: u.created_at };

/* ---------------------------------------------------------------- matches */

export function ensureMatch({ id, name, teamA, teamB, venue }) {
  const db = getDb();
  const existing = db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
  if (existing) return existing;
  db.prepare(
    `INSERT INTO matches (id, name, team_a, team_b, venue, status, instance, created_at)
     VALUES (?, ?, ?, ?, ?, 'live', 1, ?)`
  ).run(id, name, teamA, teamB, venue, now());
  return db.prepare('SELECT * FROM matches WHERE id = ?').get(id);
}

export function getMatch(id) {
  return getDb().prepare('SELECT * FROM matches WHERE id = ?').get(id);
}

export function listMatches() {
  const db = getDb();
  const matches = db.prepare('SELECT * FROM matches ORDER BY created_at DESC').all();
  return matches.map((m) => ({ ...matchView(m), ...scorecardOf(m) }));
}

export function matchView(m) {
  return {
    id: m.id,
    name: m.name,
    teamA: m.team_a,
    teamB: m.team_b,
    venue: m.venue,
    format: m.format,
    status: m.status,
    instance: m.instance,
  };
}

/* --------------------------------------------------------------- innings */

export function currentInnings(matchId, instance) {
  return getDb()
    .prepare(
      `SELECT * FROM innings WHERE match_id = ? AND instance = ?
       ORDER BY innings_no DESC LIMIT 1`
    )
    .get(matchId, instance);
}

export function inningsOf(matchId, instance) {
  return getDb()
    .prepare('SELECT * FROM innings WHERE match_id = ? AND instance = ? ORDER BY innings_no')
    .all(matchId, instance);
}

export function createInnings({ matchId, instance, inningsNo, battingTeam, bowlingTeam }) {
  const db = getDb();
  db.prepare(
    `INSERT INTO innings (match_id, instance, innings_no, batting_team, bowling_team, started_at)
     VALUES (?, ?, ?, ?, ?, ?)`
  ).run(matchId, instance, inningsNo, battingTeam, bowlingTeam, now());
  return currentInnings(matchId, instance);
}

/** Scoreboard for the current innings + completed innings of this instance. */
export function scorecardOf(match) {
  const db = getDb();
  const innings = inningsOf(match.id, match.instance);
  const live = innings.find((i) => i.status === 'live') || innings[innings.length - 1] || null;
  const lastSeq = db
    .prepare('SELECT COALESCE(MAX(seq), 0) AS seq FROM balls WHERE match_id = ?')
    .get(match.id);
  const overRow = live
    ? db
        .prepare(
          `SELECT COALESCE(SUM(runs_total),0) AS runs FROM balls
           WHERE match_id = ? AND instance = ? AND innings = ? AND over_no = ?`
        )
        .get(match.id, match.instance, live.innings_no, live.over_no ?? 1)
    : null;

  return {
    score: live
      ? {
          innings: live.innings_no,
          runs: live.runs,
          wickets: live.wickets,
          legalBalls: live.legal_balls,
          overs: oversOf(live.legal_balls),
          runRate: runRate(live.runs, live.legal_balls),
          battingTeam: live.batting_team,
          bowlingTeam: live.bowling_team,
          status: live.status,
          thisOverRuns: overRow ? overRow.runs : 0,
        }
      : null,
    innings: innings.map((i) => ({
      innings: i.innings_no,
      battingTeam: i.batting_team,
      bowlingTeam: i.bowling_team,
      runs: i.runs,
      wickets: i.wickets,
      overs: oversOf(i.legal_balls),
      runRate: runRate(i.runs, i.legal_balls),
      status: i.status,
      summary: i.summary,
      highlights: i.highlights ? JSON.parse(i.highlights) : null,
    })),
    lastSeq: lastSeq.seq,
  };
}

/* ------------------------------------------------------------------ balls */

export function getBallsSince(matchId, since = 0, limit = 2000) {
  return getDb()
    .prepare(
      `SELECT * FROM balls WHERE match_id = ? AND seq > ? ORDER BY seq ASC LIMIT ?`
    )
    .all(matchId, Number(since) || 0, limit)
    .map(serializeBall);
}

export function getLastBall(matchId) {
  const row = getDb()
    .prepare('SELECT * FROM balls WHERE match_id = ? ORDER BY seq DESC LIMIT 1')
    .get(matchId);
  return row ? serializeBall(row) : null;
}

export function getBallBySeq(seq) {
  const row = getDb().prepare('SELECT * FROM balls WHERE seq = ?').get(seq);
  return row ? serializeBall(row) : null;
}

export function setCommentary(seq, text, source) {
  getDb()
    .prepare('UPDATE balls SET commentary = ?, commentary_source = ? WHERE seq = ?')
    .run(text, source, seq);
}

/**
 * The single write path for a delivery. One transaction guarantees the ball,
 * the innings aggregate, over results and prediction points can never disagree.
 * Returns the serialized ball plus any events the hub should fan out.
 */
export const recordBall = tx((input) => {
  const db = getDb();
  const match = getMatch(input.matchId);
  if (!match) throw new Error(`unknown match ${input.matchId}`);
  const innings = currentInnings(match.id, match.instance);
  if (!innings || innings.status !== 'live') throw new Error('no live innings');

  const legal = input.isLegal ? 1 : 0;
  const runsTotal = (input.runsBat || 0) + (input.extras || 0);
  const wicket = input.wicket ? 1 : 0;

  const overNo = Math.floor(innings.legal_balls / 6) + 1;
  const ballNo = (innings.legal_balls % 6) + 1;
  const deliveries = db
    .prepare(
      `SELECT COUNT(*) AS c FROM balls
       WHERE match_id = ? AND instance = ? AND innings = ? AND over_no = ?`
    )
    .get(match.id, match.instance, innings.innings_no, overNo).c;

  const scoreRuns = innings.runs + runsTotal;
  const scoreWickets = innings.wickets + wicket;
  const scoreLegal = innings.legal_balls + legal;
  const createdAt = now();

  const info = db
    .prepare(
      `INSERT INTO balls (match_id, instance, innings, over_no, delivery_no, ball_no,
        runs_bat, extras, extra_type, is_legal, wicket, wicket_type, batter, bowler,
        runs_total, score_runs, score_wickets, score_legal_balls, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    )
    .run(
      match.id,
      match.instance,
      innings.innings_no,
      overNo,
      deliveries + 1,
      legal ? ballNo : ballNo - 1, // an illegal delivery repeats the legal slot
      input.runsBat || 0,
      input.extras || 0,
      input.extraType || null,
      legal,
      wicket,
      input.wicketType || null,
      input.batter,
      input.bowler,
      runsTotal,
      scoreRuns,
      scoreWickets,
      scoreLegal,
      createdAt
    );

  db.prepare(
    `UPDATE innings SET runs = ?, wickets = ?, legal_balls = ?, extras = ? WHERE id = ?`
  ).run(scoreRuns, scoreWickets, scoreLegal, innings.extras + (input.extras || 0), innings.id);

  const ball = serializeBall(db.prepare('SELECT * FROM balls WHERE seq = ?').get(info.lastInsertRowid));
  const events = [];

  // ---- over finished? score the predictions for it (M4)
  if (legal && scoreLegal % 6 === 0) {
    const runsThisOver = db
      .prepare(
        `SELECT COALESCE(SUM(runs_total),0) AS r FROM balls
         WHERE match_id = ? AND instance = ? AND innings = ? AND over_no = ?`
      )
      .get(match.id, match.instance, innings.innings_no, overNo).r;
    const bucket = bucketOf(runsThisOver);
    db.prepare(
      `INSERT OR IGNORE INTO over_results (match_id, instance, innings, over_no, runs, bucket)
       VALUES (?,?,?,?,?,?)`
    ).run(match.id, match.instance, innings.innings_no, overNo, runsThisOver, bucket);

    const preds = db
      .prepare(
        `SELECT * FROM predictions
         WHERE match_id = ? AND instance = ? AND innings = ? AND over_no = ? AND points IS NULL`
      )
      .all(match.id, match.instance, innings.innings_no, overNo);
    const upd = db.prepare('UPDATE predictions SET points = ? WHERE id = ?');
    for (const p of preds) upd.run(scorePrediction(p.bucket, runsThisOver), p.id);

    events.push({
      event: 'over_complete',
      matchId: match.id,
      innings: innings.innings_no,
      over: overNo,
      runs: runsThisOver,
      bucket,
      predictionsScored: preds.length,
      overLabel: `${oversOf(scoreLegal - 1)}`,
      lastBall: ball,
    });
  }

  // ---- innings finished? (M2 + G2 hook)
  if (isInningsOver({ legalBalls: scoreLegal, wickets: scoreWickets })) {
    db.prepare(`UPDATE innings SET status = 'complete', ended_at = ? WHERE id = ?`).run(now(), innings.id);
    events.push({
      event: 'innings_complete',
      matchId: match.id,
      instance: match.instance,
      innings: innings.innings_no,
      runs: scoreRuns,
      wickets: scoreWickets,
      overs: oversOf(scoreLegal),
      battingTeam: innings.batting_team,
    });
  }

  return { ball, events, match, innings };
});

/* ------------------------------------------------------------ predictions */

export function overHasStarted(matchId, instance, inningsNo, overNo) {
  return Boolean(
    getDb()
      .prepare(
        `SELECT 1 FROM balls WHERE match_id = ? AND instance = ? AND innings = ? AND over_no = ? LIMIT 1`
      )
      .get(matchId, instance, inningsNo, overNo)
  );
}

export function currentOverNumber(matchId, instance, inningsNo) {
  const inn = getDb()
    .prepare('SELECT legal_balls FROM innings WHERE match_id = ? AND instance = ? AND innings_no = ?')
    .get(matchId, instance, inningsNo);
  return inn ? Math.floor(inn.legal_balls / 6) + 1 : 1;
}

export function createPrediction({ matchId, instance, innings, over, userId, bucket }) {
  const db = getDb();
  try {
    const info = db
      .prepare(
        `INSERT INTO predictions (match_id, instance, innings, over_no, user_id, bucket, created_at)
         VALUES (?,?,?,?,?,?,?)`
      )
      .run(matchId, instance, innings, over, userId, bucket, now());
    return { ok: true, prediction: db.prepare('SELECT * FROM predictions WHERE id = ?').get(info.lastInsertRowid) };
  } catch (err) {
    if (String(err.message).includes('UNIQUE')) return { ok: false, reason: 'duplicate' };
    throw err;
  }
}

export function predictionForUser({ matchId, instance, innings, over, userId }) {
  return getDb()
    .prepare(
      `SELECT * FROM predictions WHERE match_id = ? AND instance = ? AND innings = ?
       AND over_no = ? AND user_id = ?`
    )
    .get(matchId, instance, innings, over, userId);
}

/** Most recent pick by a fan this match instance — survives the over ticking over. */
export function lastPredictionForUser({ matchId, instance, userId }) {
  return getDb()
    .prepare(
      `SELECT * FROM predictions WHERE match_id = ? AND instance = ? AND user_id = ?
       ORDER BY innings DESC, over_no DESC, id DESC LIMIT 1`
    )
    .get(matchId, instance, userId);
}

export function predictionsForOver({ matchId, instance, innings, over }) {
  return getDb()
    .prepare(
      `SELECT p.*, u.name FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ? AND p.instance = ? AND p.innings = ? AND p.over_no = ?`
    )
    .all(matchId, instance, innings, over);
}

export function leaderboard(matchId, instance) {
  const rows = getDb()
    .prepare(
      `SELECT p.user_id AS userId, u.name AS name,
              COALESCE(SUM(p.points),0) AS points,
              COUNT(p.id) AS predictions,
              SUM(CASE WHEN p.points = 10 THEN 1 ELSE 0 END) AS exact,
              SUM(CASE WHEN p.points = 3 THEN 1 ELSE 0 END) AS near,
              SUM(CASE WHEN p.points = 0 THEN 1 ELSE 0 END) AS missed,
              SUM(CASE WHEN p.points IS NULL THEN 1 ELSE 0 END) AS pending
       FROM predictions p JOIN users u ON u.id = p.user_id
       WHERE p.match_id = ? AND p.instance = ?
       GROUP BY p.user_id
       ORDER BY points DESC, exact DESC, predictions ASC, u.name ASC`
    )
    .all(matchId, instance);
  return rows.map((r, i) => ({ rank: i + 1, ...r }));
}

/* ------------------------------------------------------------------- chat */

export function recentChatCount(matchId, userId, sinceIso) {
  return getDb()
    .prepare(
      `SELECT COUNT(*) AS c FROM chat_messages
       WHERE match_id = ? AND user_id = ? AND blocked = 0 AND created_at >= ?`
    )
    .get(matchId, userId, sinceIso).c;
}

export function insertChat({ matchId, userId, name, text, blocked = false }) {
  const db = getDb();
  const createdAt = now();
  const info = db
    .prepare(
      `INSERT INTO chat_messages (match_id, user_id, name, text, blocked, created_at)
       VALUES (?,?,?,?,?,?)`
    )
    .run(matchId, userId, name, text, blocked ? 1 : 0, createdAt);
  return {
    id: info.lastInsertRowid,
    matchId,
    userId,
    name,
    text,
    blocked: Boolean(blocked),
    at: createdAt,
  };
}

export function recentChat(matchId, limit = 50) {
  return getDb()
    .prepare(
      `SELECT * FROM chat_messages WHERE match_id = ? AND blocked = 0
       ORDER BY id DESC LIMIT ?`
    )
    .all(matchId, limit)
    .reverse()
    .map((r) => ({
      id: r.id,
      matchId: r.match_id,
      userId: r.user_id,
      name: r.name,
      text: r.text,
      at: r.created_at,
    }));
}

/* -------------------------------------------------------------- AI context */

/** Every number the AI is allowed to say. Nothing else may appear in an answer. */
export function matchFacts(matchId) {
  const db = getDb();
  const match = getMatch(matchId);
  if (!match) return null;
  const card = scorecardOf(match);
  const live = card.innings.find((i) => i.status === 'live') || card.innings[card.innings.length - 1];

  const batters = db
    .prepare(
      `SELECT batter AS name, SUM(runs_bat) AS runs,
              SUM(CASE WHEN is_legal = 0 OR extra_type IS NOT NULL THEN 1 ELSE 0 END) AS ignored,
              COUNT(*) AS balls
       FROM balls WHERE match_id = ? AND instance = ?
       GROUP BY batter ORDER BY runs DESC`
    )
    .all(matchId, match.instance)
    .map((b) => ({ name: b.name, runs: b.runs, balls: b.balls }));

  const bowlers = db
    .prepare(
      `SELECT bowler AS name, COUNT(*) AS balls,
              SUM(runs_total) AS runsConceded,
              SUM(CASE WHEN wicket = 1 AND wicket_type != 'run out' THEN 1 ELSE 0 END) AS wickets
       FROM balls WHERE match_id = ? AND instance = ?
       GROUP BY bowler ORDER BY wickets DESC, runsConceded ASC`
    )
    .all(matchId, match.instance);

  const sixes = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN runs_bat = 6 THEN 1 ELSE 0 END),0) AS sixes,
              COALESCE(SUM(CASE WHEN runs_bat = 4 THEN 1 ELSE 0 END),0) AS fours
       FROM balls WHERE match_id = ? AND instance = ?`
    )
    .get(matchId, match.instance);

  const last = getLastBall(matchId);
  const board = leaderboard(matchId, match.instance);

  return {
    match: matchView(match),
    score: card.score,
    innings: card.innings,
    lastSeq: card.lastSeq,
    batters,
    bowlers,
    sixes: sixes.sixes,
    fours: sixes.fours,
    lastBall: last,
    leaderboard: board.slice(0, 5),
    chatCount: db
      .prepare('SELECT COUNT(*) AS c FROM chat_messages WHERE match_id = ? AND blocked = 0')
      .get(matchId).c,
    predictionCount: db
      .prepare('SELECT COUNT(*) AS c FROM predictions WHERE match_id = ? AND instance = ?')
      .get(matchId, match.instance).c,
  };
}

export function saveInningsSummary(inningsRowId, summary, highlights) {
  getDb()
    .prepare('UPDATE innings SET summary = ?, highlights = ? WHERE id = ?')
    .run(summary, JSON.stringify(highlights || []), inningsRowId);
}
