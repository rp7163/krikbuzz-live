// Pure cricket domain helpers. No IO, so all of this is unit-testable.
export const BUCKETS = ['0-5', '6-10', '11+'];

export const isLegal = (ball) => Boolean(ball.is_legal ?? ball.isLegal ?? 1);

/** Overs as "12.4" — only legal balls advance the over counter (contract M2). */
export function oversOf(legalBalls) {
  const overs = Math.floor(legalBalls / 6);
  const balls = legalBalls % 6;
  return `${overs}.${balls}`;
}

/** Run rate = runs / (legal balls / 6). Guarded against division by zero. */
export function runRate(runs, legalBalls) {
  if (!legalBalls) return 0;
  return Math.round((runs / (legalBalls / 6)) * 100) / 100;
}

export function bucketOf(runs) {
  if (runs <= 5) return '0-5';
  if (runs <= 10) return '6-10';
  return '11+';
}

export const bucketIndex = (bucket) => BUCKETS.indexOf(bucket);

/**
 * Scoring: 10 points for the exact bucket, 3 for a neighbouring bucket
 * (0-5 <-> 6-10 <-> 11+), 0 otherwise. Adjacent means index distance 1.
 */
export function scorePrediction(predictedBucket, actualRuns) {
  const actual = bucketOf(actualRuns);
  const d = Math.abs(bucketIndex(predictedBucket) - bucketIndex(actual));
  if (d === 0) return 10;
  if (d === 1) return 3;
  return 0;
}

export function isInningsOver({ legalBalls, wickets, maxOvers = 20, maxWickets = 10 }) {
  return legalBalls >= maxOvers * 6 || wickets >= maxWickets;
}

/** Consistent wire shape for a stored delivery (HTTP replay + WebSocket). */
export function serializeBall(row) {
  if (!row) return null;
  return {
    type: 'ball',
    seq: row.seq,
    matchId: row.match_id,
    innings: row.innings,
    over: row.over_no,
    delivery: row.delivery_no,
    ball: row.ball_no,
    runs: row.runs_total,
    runsBat: row.runs_bat,
    extras: row.extras,
    extraType: row.extra_type,
    isLegal: Boolean(row.is_legal),
    wicket: Boolean(row.wicket),
    wicketType: row.wicket_type,
    batter: row.batter,
    bowler: row.bowler,
    score: {
      runs: row.score_runs,
      wickets: row.score_wickets,
      legalBalls: row.score_legal_balls,
      overs: oversOf(row.score_legal_balls),
      runRate: runRate(row.score_runs, row.score_legal_balls),
    },
    commentary: row.commentary || null,
    commentarySource: row.commentary_source || null,
    at: row.created_at,
  };
}
