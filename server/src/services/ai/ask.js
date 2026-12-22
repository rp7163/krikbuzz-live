// M6(b): "Ask the match".
// Answers are computed from stored rows first and the model is only ever used
// as a *phraser* over that fact sheet. Every model answer is re-checked against
// the fact sheet's numbers; if it fails, we return the deterministic answer.
import { matchFacts } from '../store.js';
import { generate, llmEnabled } from './provider.js';
import { cleanLine, isGrounded, looksLikeRefusalOrLeak } from './guardrails.js';
import { bucketOf, runRate } from '../../lib/cricket.js';

export const REFUSAL =
  "I can only answer from this match's stored data, and I don't have that. Try asking about the current score, the top scorer, the run rate, the last ball, or the prediction leaderboard.";

const MAX_OVER_BALLS = 120;

/** Everything the answer is allowed to contain, including derived numbers. */
export function buildAnswerFacts(facts) {
  const score = facts.score || {};
  const legalBalls = score.legalBalls ?? 0;
  const first = facts.batters?.[0] || null;
  const bestBowler = facts.bowlers?.[0] || null;
  return {
    ...facts,
    derived: {
      ballsRemaining: Math.max(0, MAX_OVER_BALLS - legalBalls),
      oversRemaining: Math.max(0, 20 - Math.floor(legalBalls / 6)),
      runRate: runRate(score.runs ?? 0, legalBalls),
      currentOverRuns: score.thisOverRuns ?? 0,
      topScorer: first ? { name: first.name, runs: first.runs, balls: first.balls } : null,
      bestBowler: bestBowler
        ? { name: bestBowler.name, wickets: bestBowler.wickets, runsConceded: bestBowler.runsConceded }
        : null,
      leader: facts.leaderboard?.[0] || null,
      currentBucket: bucketOf(score.thisOverRuns ?? 0),
    },
  };
}

const R = (re) => (q) => re.test(q);

export const INTENTS = [
  {
    id: 'top_scorer',
    test: R(/\b(top|highest|best|most)\b.*\b(scorer|scoring|run scorer|runs)\b|\btop scorer\b|\bwho scored the most\b/i),
    answer: (f) =>
      f.derived.topScorer
        ? `${f.derived.topScorer.name} is the top scorer with ${f.derived.topScorer.runs} runs from ${f.derived.topScorer.balls} balls.`
        : 'No runs have been scored yet, so there is no top scorer.',
  },
  {
    id: 'best_bowler',
    test: R(/\b(best|most)\b.*\b(bowler|wickets|bowling)\b|\bwho has the most wickets\b/i),
    answer: (f) =>
      f.derived.bestBowler
        ? `${f.derived.bestBowler.name} leads the bowling with ${f.derived.bestBowler.wickets} wickets for ${f.derived.bestBowler.runsConceded} runs.`
        : null,
  },
  {
    id: 'score',
    test: R(/\b(score|scorecard|how many runs|what.*(runs|score)|current score|state of the (game|match))\b/i),
    answer: (f) =>
      f.score
        ? `${f.score.battingTeam} are ${f.score.runs}/${f.score.wickets} after ${f.score.overs} overs, run rate ${runRate(f.score.runs, f.score.legalBalls)}.`
        : null,
  },
  {
    id: 'run_rate',
    test: R(/\brun rate\b|\brequired rate\b|\brr\b/i),
    answer: (f) =>
      f.score
        ? `The current run rate is ${runRate(f.score.runs, f.score.legalBalls)} after ${f.score.overs} overs.`
        : null,
  },
  {
    id: 'boundaries',
    test: R(/\b(sixes|six|fours|four|boundar)/i),
    answer: (f) => `This match has produced ${f.sixes} sixes and ${f.fours} fours so far.`,
  },
  {
    id: 'last_ball',
    test: R(/\blast ball\b|\bprevious ball\b|\bwhat just happened\b|\bjust now\b/i),
    answer: (f) =>
      f.lastBall
        ? `On the last ball, ${f.lastBall.batter} scored ${f.lastBall.runs} off ${f.lastBall.bowler}${f.lastBall.wicket ? ' and was out' : ''} — the score moved to ${f.lastBall.score.runs}/${f.lastBall.score.wickets}.`
        : null,
  },
  {
    id: 'balls_left',
    test: R(/\bhow many (balls|overs)\b.*\b(left|remaining)\b|\b(balls|overs) left\b/i),
    answer: (f) =>
      f.score
        ? `${f.derived.ballsRemaining} balls remain in the innings, that is ${f.derived.oversRemaining} overs.`
        : null,
  },
  {
    id: 'wickets',
    test: R(/\bhow many wickets\b|\bwickets (have )?fallen\b/i),
    answer: (f) => (f.score ? `${f.score.wickets} wickets have fallen; ${f.score.battingTeam} are ${f.score.runs}/${f.score.wickets}.` : null),
  },
  {
    id: 'prediction_leader',
    test: R(/\b(leaderboard|prediction|who is (winning|leading) the (predictions|leaderboard)|top fan)\b/i),
    answer: (f) =>
      f.derived.leader
        ? `${f.derived.leader.name} leads the prediction leaderboard with ${f.derived.leader.points} points from ${f.derived.leader.predictions} predictions.`
        : 'No predictions have been scored yet, so the leaderboard is empty.',
  },
  {
    id: 'who_is_winning',
    test: R(/\bwho is (winning|ahead|on top)\b|\bwho will win\b|\bresult\b/i),
    answer: (f) => {
      if (!f.innings || f.innings.length === 0) return null;
      if (f.innings.length === 1) {
        return `${f.innings[0].battingTeam} are batting on ${f.innings[0].runs}/${f.innings[0].wickets} after ${f.innings[0].overs} overs. There is no second-innings target yet, so nobody is ahead.`;
      }
      return f.score
        ? `${f.score.battingTeam} are ${f.score.runs}/${f.score.wickets} chasing ${f.innings[0].runs}, needing ${f.innings[0].runs - f.score.runs} more runs from ${f.derived.ballsRemaining} balls.`
        : null;
    },
  },
  {
    id: 'this_over',
    test: R(/\bthis over\b|\bcurrent over\b/i),
    answer: (f) =>
      f.score
        ? `This over has produced ${f.score.thisOverRuns} runs, which is in the ${bucketOf(f.score.thisOverRuns)} bucket.`
        : null,
  },
];

const SYSTEM = `You answer questions about ONE cricket match using ONLY the JSON fact sheet.
Return strict JSON: {"answer": "...", "canAnswer": true|false}.
Rules:
1. Never state a number that is not literally in the fact sheet. No estimating, no rounding, no extrapolation.
2. If the fact sheet cannot answer the question, return {"answer":"","canAnswer":false}.
3. Max 40 words. No preamble, no markdown.
4. Always answer in a full sentence that names the player or team the number refers to. Never reply with a bare number or a bare name.`;

export function deterministicAnswer(question, facts) {
  const q = String(question || '');
  for (const intent of INTENTS) {
    if (intent.test(q)) {
      const text = intent.answer(facts);
      if (text) return text;
    }
  }
  return null;
}

/**
 * @returns {Promise<{answer:string, source:'llm'|'rules'|'refusal', intent?:string}>}
 */
export async function askMatch(matchId, question) {
  const base = matchFacts(matchId);
  if (!base) return { answer: "I can't find that match.", source: 'refusal' };
  const facts = buildAnswerFacts(base);

  const ruleAnswer = deterministicAnswer(question, facts);
  const intent = INTENTS.find((i) => i.test(String(question)))?.id;

  // Ask the model only when it can add phrasing value; it must stay grounded.
  if (llmEnabled()) {
    const raw = await generate({
      system: SYSTEM,
      user: JSON.stringify({ question, facts: condense(facts) }),
      json: true,
      timeoutMs: 2500,
    });
    if (raw) {
      const parsed = safeJson(raw);
      const text = cleanLine(parsed?.answer);
      const canAnswer = parsed?.canAnswer !== false;
      if (
        canAnswer &&
        text &&
        text.length <= 320 &&
        !looksLikeRefusalOrLeak(text) &&
        isGrounded(text, facts)
      ) {
        return { answer: text, source: 'llm', intent };
      }
      if (parsed && parsed.canAnswer === false && !ruleAnswer) {
        return { answer: REFUSAL, source: 'refusal', intent };
      }
      if (text) console.warn('[ask] rejected ungrounded model answer:', text);
    }
  }

  if (ruleAnswer) return { answer: ruleAnswer, source: 'rules', intent };
  return { answer: REFUSAL, source: 'refusal', intent };
}

function safeJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    const m = String(text).match(/\{[\s\S]*\}/);
    if (m) {
      try {
        return JSON.parse(m[0]);
      } catch {
        return null;
      }
    }
    return null;
  }
}

/** Keep the fact sheet small and numeric — cheaper prompt, fewer hallucinations. */
function condense(facts) {
  return {
    match: facts.match,
    score: facts.score,
    innings: facts.innings,
    topBatters: facts.batters.slice(0, 5),
    bowlers: facts.bowlers.slice(0, 5),
    sixes: facts.sixes,
    fours: facts.fours,
    lastBall: facts.lastBall && {
      batter: facts.lastBall.batter,
      bowler: facts.lastBall.bowler,
      runs: facts.lastBall.runs,
      wicket: facts.lastBall.wicket,
      score: facts.lastBall.score,
    },
    leaderboard: facts.leaderboard,
    derived: facts.derived,
  };
}

export default { askMatch, deterministicAnswer, REFUSAL, INTENTS, buildAnswerFacts };
