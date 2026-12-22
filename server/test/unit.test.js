// Pure domain unit tests: scorecard math, buckets, prediction scoring, guardrails.
import test from 'node:test';
import assert from 'node:assert/strict';
import { oversOf, runRate, bucketOf, scorePrediction, serializeBall } from '../src/lib/cricket.js';
import { isGrounded, extractNumbers, allowedNumbers } from '../src/services/ai/guardrails.js';
import { deterministicAnswer, buildAnswerFacts, REFUSAL } from '../src/services/ai/ask.js';
import { localModerate } from '../src/services/ai/moderation.js';
import { templateCommentary } from '../src/services/ai/commentary.js';

test('overs count legal balls only', () => {
  assert.equal(oversOf(0), '0.0');
  assert.equal(oversOf(5), '0.5');
  assert.equal(oversOf(6), '1.0');
  assert.equal(oversOf(121), '20.1');
});

test('run rate is runs per over, guarded at zero balls', () => {
  assert.equal(runRate(0, 0), 0);
  assert.equal(runRate(60, 60), 6);
  assert.equal(runRate(85, 63), 8.1);
});

test('runs buckets follow the contract', () => {
  assert.equal(bucketOf(0), '0-5');
  assert.equal(bucketOf(5), '0-5');
  assert.equal(bucketOf(6), '6-10');
  assert.equal(bucketOf(10), '6-10');
  assert.equal(bucketOf(11), '11+');
  assert.equal(bucketOf(24), '11+');
});

test('prediction scoring: 10 exact, 3 neighbour, 0 otherwise', () => {
  assert.equal(scorePrediction('6-10', 7), 10);
  assert.equal(scorePrediction('6-10', 13), 3); // 11+ is adjacent
  assert.equal(scorePrediction('6-10', 3), 3); // 0-5 is adjacent
  assert.equal(scorePrediction('0-5', 12), 0); // two buckets away
  assert.equal(scorePrediction('11+', 11), 10);
});

test('serializeBall exposes a stable wire shape', () => {
  const ball = serializeBall({
    seq: 7,
    match_id: 'demo',
    innings: 1,
    over_no: 2,
    delivery_no: 3,
    ball_no: 3,
    runs_total: 4,
    runs_bat: 4,
    extras: 0,
    extra_type: null,
    is_legal: 1,
    wicket: 0,
    wicket_type: null,
    batter: 'A. Rathod',
    bowler: 'M. Pathan',
    score_runs: 24,
    score_wickets: 1,
    score_legal_balls: 9,
    created_at: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(ball.type, 'ball');
  assert.equal(ball.seq, 7);
  assert.equal(ball.score.overs, '1.3');
  assert.equal(ball.score.runRate, 16);
  assert.equal(ball.wicket, false);
});

test('illegal deliveries do not advance the over', () => {
  const wide = serializeBall({
    seq: 1, match_id: 'demo', innings: 1, over_no: 1, delivery_no: 4, ball_no: 3,
    runs_total: 1, runs_bat: 0, extras: 1, extra_type: 'wide', is_legal: 0, wicket: 0,
    wicket_type: null, batter: 'A', bowler: 'B', score_runs: 10, score_wickets: 0,
    score_legal_balls: 3, created_at: 'x',
  });
  assert.equal(wide.isLegal, false);
  assert.equal(wide.score.overs, '0.3');
});

test('grounding guardrail rejects invented numbers', () => {
  const facts = { score: { runs: 142, wickets: 3, overs: '16.4' }, top: { name: 'A. Rathod', runs: 41, balls: 28 } };
  assert.equal(isGrounded('A. Rathod has 41 runs from 28 balls.', facts), true);
  assert.equal(isGrounded('Kohli scored 87 off 52.', facts), false);
  assert.equal(isGrounded('The score is 142/3 after 16.4 overs.', facts), true);
  assert.equal(isGrounded('They need 61 from 20 balls.', facts), false); // 61 & 20 absent
});

test('allowedNumbers collects nested numeric leaves and formatted strings', () => {
  const { numbers, strings } = allowedNumbers({ a: 5, b: ['x 3.2 y', { c: 7.5 }] });
  assert.ok(numbers.has(5));
  assert.ok(numbers.has(7.5));
  assert.ok(strings.has('3.2'));
  assert.deepEqual(extractNumbers('12.4 overs, 9 runs'), ['12.4', '9']);
});

test('rule-based answers are derived from data, and unsupported questions refuse', () => {
  const facts = buildAnswerFacts({
    match: { id: 'demo', teamA: 'GT', teamB: 'RR' },
    score: {
      innings: 1, runs: 142, wickets: 3, legalBalls: 100, overs: '16.4', runRate: 8.52,
      battingTeam: 'Gujarat Titans', bowlingTeam: 'Rajasthan Royals', status: 'live', thisOverRuns: 7,
    },
    innings: [{ innings: 1, runs: 142, wickets: 3, overs: '16.4', battingTeam: 'Gujarat Titans' }],
    batters: [{ name: 'A. Rathod', runs: 61, balls: 40 }, { name: 'K. Menon', runs: 22, balls: 18 }],
    bowlers: [{ name: 'M. Pathan', wickets: 2, runsConceded: 24 }],
    sixes: 6,
    fours: 11,
    lastBall: { batter: 'K. Menon', bowler: 'M. Pathan', runs: 1, wicket: false, score: { runs: 142, wickets: 3 } },
    leaderboard: [{ name: 'Fan One', points: 23, predictions: 3 }],
    chatCount: 12,
    predictionCount: 9,
    lastSeq: 100,
  });

  assert.match(deterministicAnswer('who is the top scorer?', facts), /A\. Rathod.*61 runs/);
  assert.match(deterministicAnswer('what is the score?', facts), /142\/3.*16\.4/);
  assert.match(deterministicAnswer('run rate?', facts), /8\.52/);
  assert.match(deterministicAnswer('how many sixes?', facts), /6 sixes/);
  assert.equal(deterministicAnswer('what will the weather be?', facts), null);
  assert.match(REFUSAL, /only answer from this match/i);
});

test('moderation blocks abuse, links, shouting and spam but allows banter', () => {
  assert.equal(localModerate('you are a stupid idiot').blocked, true);
  assert.equal(localModerate('go to https://scam.example now').blocked, true);
  assert.equal(localModerate('WHAT AN ABSOLUTELY AMAZING SHOT').blocked, true);
  assert.equal(localModerate('aaaaaaaaaaa').blocked, true);
  const ok = localModerate('What a shot by Rathod, great over for GT!');
  assert.equal(ok.blocked, false);
  assert.equal(localModerate('This umpiring is rubbish, sort it out').blocked, false);
});

test('template commentary always returns one grounded line', () => {
  const ball = {
    seq: 12, innings: 1, batter: 'A. Rathod', bowler: 'M. Pathan',
    runsBat: 6, extras: 0, extraType: null, wicket: false, wicketType: null,
    score: { runs: 88, wickets: 2, overs: '9.3', runRate: 9.4 },
  };
  const line = templateCommentary(ball);
  assert.ok(line.length > 0);
  assert.match(line, /SIX|Maximum/);
  assert.match(line, /88\/2 \(9\.3\)/);
  const wicketLine = templateCommentary({ ...ball, runsBat: 0, wicket: true, wicketType: 'bowled' });
  assert.match(wicketLine, /WICKET|Gone|Timber/);
});
