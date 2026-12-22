import { Router } from 'express';
import config from '../config.js';
import { requireAdmin, requireAuth, optionalAuth } from '../auth.js';
import { BUCKETS } from '../lib/cricket.js';
import { moderate } from '../services/ai/moderation.js';
import { askMatch } from '../services/ai/ask.js';
import { llmEnabled } from '../services/ai/provider.js';
import {
  createPrediction,
  currentInnings,
  currentOverNumber,
  getBallBySeq,
  getBallsSince,
  getMatch,
  getLastBall,
  inningsOf,
  insertChat,
  leaderboard,
  listMatches,
  matchView,
  overHasStarted,
  lastPredictionForUser,
  predictionForUser,
  predictionsForOver,
  recentChat,
  recentChatCount,
  scorecardOf,
} from '../services/store.js';

export function createApiRouter({ hub, simulator }) {
  const router = Router();
  const fail = (res, code, message, status = 400, extra = {}) =>
    res.status(status).json({ error: code, message, ...extra });

  /** The over a fan may still predict: the current one if not begun, else the next. */
  const openOverFor = (match, innings) => {
    if (!innings || innings.status !== 'live') return null;
    const current = currentOverNumber(match.id, match.instance, innings.innings_no);
    if (current > 20) return null;
    const started = overHasStarted(match.id, match.instance, innings.innings_no, current);
    const open = started ? current + 1 : current;
    return open > 20 ? null : open;
  };

  const withMatch = (req, res, next) => {
    const match = getMatch(req.params.id);
    if (!match) return fail(res, 'not_found', `No match with id ${req.params.id}`, 404);
    req.match = match;
    next();
  };

  /* --------------------------------------------------------------- matches */

  router.get('/matches', (_req, res) => {
    const matches = listMatches();
    // keep `demo` first: it is the always-live one
    matches.sort((a, b) => (a.id === config.demoMatchId ? -1 : b.id === config.demoMatchId ? 1 : 0));
    res.json({ matches });
  });

  router.get('/matches/:id', withMatch, (req, res) => {
    res.json({ match: { ...matchView(req.match), ...scorecardOf(req.match) } });
  });

  /** M2 replay endpoint: every ball after `since`, oldest first. */
  router.get('/matches/:id/balls', withMatch, (req, res) => {
    const since = Number(req.query.since ?? 0);
    const limit = Math.min(Number(req.query.limit ?? 2000) || 2000, 5000);
    const balls = getBallsSince(req.match.id, Number.isFinite(since) ? since : 0, limit);
    res.json({
      balls,
      since: Number.isFinite(since) ? since : 0,
      lastSeq: balls.length ? balls[balls.length - 1].seq : Number(req.query.since ?? 0),
      matchId: req.match.id,
    });
  });

  router.get('/matches/:id/scorecard', withMatch, (req, res) => {
    res.json({ matchId: req.match.id, ...scorecardOf(req.match) });
  });

  router.get('/matches/:id/last-ball', withMatch, (req, res) => {
    const ball = getLastBall(req.match.id);
    if (req.query.seq) {
      const specific = getBallBySeq(Number(req.query.seq));
      return res.json({ ball: specific });
    }
    res.json({ ball });
  });

  /* ----------------------------------------------------------- predictions */

  /** Snapshot for the prediction card: which over is open, what I picked. */
  router.get('/matches/:id/predictions', withMatch, optionalAuth, (req, res) => {
    const { match } = req;
    const innings = currentInnings(match.id, match.instance);
    if (!innings) return fail(res, 'no_innings', 'Match has no live innings', 409);
    const openOver = openOverFor(match, innings);
    const over = openOver;
    const locked = openOver === null;
    const mine = req.user
      ? predictionForUser({
          matchId: match.id,
          instance: match.instance,
          innings: innings.innings_no,
          over,
          userId: req.user.id,
        })
      : null;
    const last = req.user
      ? lastPredictionForUser({ matchId: match.id, instance: match.instance, userId: req.user.id })
      : null;
    res.json({
      innings: innings.innings_no,
      over: openOver,
      locked,
      currentOver: currentOverNumber(match.id, match.instance, innings.innings_no),
      buckets: BUCKETS,
      prediction: mine
        ? { id: mine.id, bucket: mine.bucket, over: mine.over_no, innings: mine.innings, points: mine.points }
        : null,
      lastPrediction: last
        ? { id: last.id, bucket: last.bucket, over: last.over_no, innings: last.innings, points: last.points }
        : null,
      entries: predictionsForOver({
        matchId: match.id,
        instance: match.instance,
        innings: innings.innings_no,
        over,
      }).map((p) => ({ name: p.name, bucket: p.bucket, points: p.points })),
    });
  });

  /** M4: one prediction per fan per over, locked once the over starts. */
  router.post('/matches/:id/predictions', withMatch, requireAuth, (req, res) => {
    const { innings, over, bucket } = req.body || {};
    const { match } = req;

    if (!BUCKETS.includes(bucket)) {
      return fail(res, 'validation', `bucket must be one of ${BUCKETS.join(', ')}`);
    }
    if (!Number.isInteger(Number(innings)) || !Number.isInteger(Number(over))) {
      return fail(res, 'validation', 'innings and over must be integers');
    }
    const inningsNo = Number(innings);
    const overNo = Number(over);

    const live = currentInnings(match.id, match.instance);
    if (!live) return fail(res, 'no_innings', 'Match has no live innings', 409);
    if (inningsNo !== live.innings_no) {
      return fail(res, 'innings_closed', `Innings ${inningsNo} is not the live innings (${live.innings_no})`, 409);
    }
    // The book opens for the next over as soon as the current one starts, and
    // closes the instant the first ball of that over is bowled.
    const openOver = openOverFor(match, live);
    if (openOver === null) {
      return fail(res, 'locked', 'The innings is finishing — no more predictions', 409);
    }
    if (overNo < openOver) {
      return fail(res, 'locked', `Over ${overNo} has started — predictions are locked`, 409);
    }
    if (overNo > openOver) {
      return fail(res, 'too_early', `You can only predict the next over (${openOver})`, 409);
    }

    const result = createPrediction({
      matchId: match.id,
      instance: match.instance,
      innings: inningsNo,
      over: overNo,
      userId: req.user.id,
      bucket,
    });
    if (!result.ok) {
      return fail(res, 'duplicate', `You already predicted over ${overNo}`, 409);
    }
    res.status(201).json({
      prediction: {
        id: result.prediction.id,
        matchId: match.id,
        innings: inningsNo,
        over: overNo,
        bucket,
        points: null,
        createdAt: result.prediction.created_at,
      },
      message: 'Prediction locked in',
    });
  });

  router.get('/matches/:id/leaderboard', withMatch, (req, res) => {
    const rows = leaderboard(req.match.id, req.match.instance);
    const me = req.query.userId
      ? rows.find((r) => r.userId === req.query.userId)
      : undefined;
    res.json({ leaderboard: rows, matchId: req.match.id, instance: req.match.instance, me: me || null });
  });

  /* ------------------------------------------------------------------ chat */

  router.get('/matches/:id/chat', withMatch, (req, res) => {
    const limit = Math.min(Number(req.query.limit ?? 50) || 50, 200);
    res.json({ messages: recentChat(req.match.id, limit) });
  });

  /** M5: realtime chat + 5 messages / 10s + AI moderation (422 on abuse). */
  router.post('/matches/:id/chat', withMatch, optionalAuth, async (req, res) => {
    const text = typeof req.body?.text === 'string' ? req.body.text.trim() : '';
    if (!text) return fail(res, 'validation', 'text is required');
    if (text.length > 400) return fail(res, 'validation', 'message too long (max 400 chars)', 422);

    const userId = req.user?.id || `guest:${req.ip}`;
    const name = req.user?.name || 'Guest fan';
    const since = new Date(Date.now() - config.chatRateLimit.windowMs).toISOString();
    const recent = recentChatCount(req.match.id, userId, since);
    if (recent >= config.chatRateLimit.messages) {
      return fail(
        res,
        'rate_limited',
        `Slow down — max ${config.chatRateLimit.messages} messages per ${config.chatRateLimit.windowMs / 1000}s`,
        429,
        { retryAfterMs: config.chatRateLimit.windowMs }
      );
    }

    const verdict = await moderate(text);
    if (verdict.blocked) {
      insertChat({ matchId: req.match.id, userId, name, text, blocked: true });
      return fail(res, 'blocked_message', 'Message blocked by AI moderation', 422, {
        reason: verdict.reason,
        detail: verdict.detail,
      });
    }

    const message = insertChat({ matchId: req.match.id, userId, name, text });
    hub.broadcast({ type: 'chat', matchId: req.match.id, message });
    res.status(201).json({ message });
  });

  /* ------------------------------------------------------------------- AI */

  /** M6(b): grounded Q&A over stored data; refuses what it cannot source. */
  router.post('/matches/:id/ask', withMatch, optionalAuth, async (req, res) => {
    const question = typeof req.body?.question === 'string' ? req.body.question.trim() : '';
    if (!question) return fail(res, 'validation', 'question is required');
    if (question.length > 300) return fail(res, 'validation', 'question too long');
    const { answer, source } = await askMatch(req.match.id, question);
    res.json({ answer, source, grounded: source !== 'refusal', llm: llmEnabled() });
  });

  /* ------------------------------------------------------- admin: simulate */

  router.post('/matches/:id/simulate', withMatch, requireAdmin, async (req, res) => {
    if (req.params.id !== config.demoMatchId && !simulator) {
      return fail(res, 'not_supported', 'Only the demo match can be simulated', 400);
    }
    const ball = await simulator.tick({ manual: true });
    if (!ball) return fail(res, 'no_ball', 'Could not bowl a delivery right now', 409);
    res.status(201).json({ ok: true, ball });
  });

  /** G2: latest innings summary + highlights. */
  router.get('/matches/:id/summary', withMatch, (req, res) => {
    const innings = inningsOf(req.match.id, req.match.instance).filter((i) => i.status === 'complete');
    const latest = innings[innings.length - 1];
    if (!latest || !latest.summary) return res.json({ summary: null, highlights: [] });
    res.json({
      innings: latest.innings_no,
      summary: latest.summary,
      highlights: JSON.parse(latest.highlights || '[]'),
    });
  });

  /* ------------------------------------------------------ meta / devtools */

  router.get('/health/details', (_req, res) => {
    res.json({
      status: 'ok',
      llm: llmEnabled(),
      bus: hub.busName,
      ws: hub.stats(),
      sim: config.simEnabled,
      uptimeSec: Math.round(process.uptime()),
    });
  });

  return router;
}

export default createApiRouter;
