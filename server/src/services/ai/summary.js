// G2: AI innings summary with exactly 3 highlights, generated when an innings ends.
// Same guardrail contract as commentary: numbers may only come from stored data.
import { getDb } from '../../db.js';
import { generate, llmEnabled } from './provider.js';
import { cleanLine, isGrounded, looksLikeRefusalOrLeak } from './guardrails.js';
import { oversOf, runRate } from '../../lib/cricket.js';

function inningsStats(matchId, instance, inningsNo) {
  const db = getDb();
  const innings = db
    .prepare('SELECT * FROM innings WHERE match_id = ? AND instance = ? AND innings_no = ?')
    .get(matchId, instance, inningsNo);
  const topBatter = db
    .prepare(
      `SELECT batter AS name, SUM(runs_bat) AS runs, COUNT(*) AS balls FROM balls
       WHERE match_id = ? AND instance = ? AND innings = ?
       GROUP BY batter ORDER BY runs DESC LIMIT 1`
    )
    .get(matchId, instance, inningsNo);
  const topBowler = db
    .prepare(
      `SELECT bowler AS name, SUM(CASE WHEN wicket = 1 AND wicket_type != 'run out' THEN 1 ELSE 0 END) AS wickets,
              SUM(runs_total) AS runsConceded FROM balls
       WHERE match_id = ? AND instance = ? AND innings = ?
       GROUP BY bowler ORDER BY wickets DESC, runsConceded ASC LIMIT 1`
    )
    .get(matchId, instance, inningsNo);
  const biggestOver = db
    .prepare(
      `SELECT over_no, SUM(runs_total) AS runs FROM balls
       WHERE match_id = ? AND instance = ? AND innings = ?
       GROUP BY over_no ORDER BY runs DESC LIMIT 1`
    )
    .get(matchId, instance, inningsNo);
  const boundaries = db
    .prepare(
      `SELECT COALESCE(SUM(CASE WHEN runs_bat = 6 THEN 1 ELSE 0 END),0) AS sixes,
              COALESCE(SUM(CASE WHEN runs_bat = 4 THEN 1 ELSE 0 END),0) AS fours
       FROM balls WHERE match_id = ? AND instance = ? AND innings = ?`
    )
    .get(matchId, instance, inningsNo);
  return { innings, topBatter, topBowler, biggestOver, boundaries };
}

export function ruleSummary(stats) {
  const { innings, topBatter, topBowler, biggestOver, boundaries } = stats;
  const summary =
    `${innings.batting_team} posted ${innings.runs}/${innings.wickets} in ${oversOf(innings.legal_balls)} overs ` +
    `at ${runRate(innings.runs, innings.legal_balls)} an over against ${innings.bowling_team}, ` +
    `with ${boundaries.sixes} sixes and ${boundaries.fours} fours.`;
  const highlights = [
    topBatter && topBatter.runs > 0
      ? `${topBatter.name} top-scored with ${topBatter.runs} off ${topBatter.balls} balls.`
      : null,
    topBowler && topBowler.wickets > 0
      ? `${topBowler.name} led the attack with ${topBowler.wickets} wickets for ${topBowler.runsConceded}.`
      : biggestOver
        ? `The ${biggestOver.over_no}${ordinal(biggestOver.over_no)} over was the most productive with ${biggestOver.runs} runs.`
        : null,
    `${boundaries.sixes} sixes and ${boundaries.fours} fours were hit in the innings.`,
  ].filter(Boolean);
  return { summary, highlights: highlights.slice(0, 3) };
}

const ordinal = (n) => {
  const s = ['th', 'st', 'nd', 'rd'];
  const v = n % 100;
  return s[(v - 20) % 10] || s[v] || s[0];
};

const SYSTEM = `You write a 2-sentence cricket innings summary plus exactly 3 highlight lines.
Return strict JSON: {"summary":"...","highlights":["...","...","..."]}
Use only numbers that appear in the JSON stats. Never invent players or figures.`;

export async function buildInningsSummary(matchId, instance, inningsNo) {
  const stats = inningsStats(matchId, instance, inningsNo);
  const rule = ruleSummary(stats);
  if (!llmEnabled()) return { ...rule, source: 'rules', inningsId: stats.innings.id };

  const facts = {
    battingTeam: stats.innings.batting_team,
    bowlingTeam: stats.innings.bowling_team,
    runs: stats.innings.runs,
    wickets: stats.innings.wickets,
    overs: oversOf(stats.innings.legal_balls),
    runRate: runRate(stats.innings.runs, stats.innings.legal_balls),
    topBatter: stats.topBatter,
    topBowler: stats.topBowler,
    biggestOver: stats.biggestOver,
    ...stats.boundaries,
  };
  const raw = await generate({ system: SYSTEM, user: JSON.stringify(facts), json: true, timeoutMs: 3500 });
  if (!raw) return { ...rule, source: 'rules', inningsId: stats.innings.id };
  try {
    const parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? raw);
    const summary = cleanLine(parsed.summary);
    const highlights = (parsed.highlights || []).map(cleanLine).filter(Boolean).slice(0, 3);
    const ok =
      summary &&
      highlights.length === 3 &&
      !looksLikeRefusalOrLeak(summary) &&
      isGrounded(summary, facts) &&
      highlights.every((h) => isGrounded(h, facts));
    if (ok) return { summary, highlights, source: 'llm', inningsId: stats.innings.id };
    console.warn('[summary] rejected ungrounded model summary');
  } catch {
    /* fall through */
  }
  return { ...rule, source: 'rules', inningsId: stats.innings.id };
}

export default { buildInningsSummary, ruleSummary };
