// M6(a): one line of commentary per ball.
// Two-stage by design so the live feed NEVER waits on a model:
//   1. a deterministic line is written and broadcast within milliseconds
//   2. an LLM line is generated in the background from ball data only and,
//      if it passes the numeric guardrail, replaces the template line.
import { generate, llmEnabled } from './provider.js';
import { cleanLine, isGrounded, looksLikeRefusalOrLeak } from './guardrails.js';
import { setCommentary } from '../store.js';

const pick = (arr, seed) => arr[Math.abs(seed) % arr.length];

export function templateCommentary(ball) {
  const seed = ball.seq * 7 + ball.innings * 13;
  const who = ball.batter;
  const bowler = ball.bowler;
  const score = `${ball.score.runs}/${ball.score.wickets} (${ball.score.overs})`;

  if (ball.wicket) {
    return pick(
      [
        `WICKET! ${bowler} gets ${who} — ${ball.wicketType}. Krikbuzz reads ${score}.`,
        `Gone! ${who} departs to ${ball.wicketType}, ${bowler} is pumped. ${score}.`,
        `Timber! ${bowler} strikes, ${who} out ${ball.wicketType}. ${score}.`,
      ],
      seed
    );
  }
  if (ball.extraType) {
    return pick(
      [
        `${ball.extraType} — an extra run, ${who} will take it. ${score}.`,
        `Umpire signals ${ball.extraType}. ${bowler} has to bowl it again. ${score}.`,
      ],
      seed
    );
  }
  switch (ball.runsBat) {
    case 6:
      return pick(
        [`SIX! ${who} launches ${bowler} over the ropes. ${score}.`, `Maximum! ${who} clears the boundary off ${bowler}. ${score}.`],
        seed
      );
    case 4:
      return pick(
        [`FOUR! ${who} finds the gap off ${bowler}. ${score}.`, `Cracked away for four by ${who}. ${score}.`],
        seed
      );
    case 0:
      return pick(
        [`Dot ball. ${bowler} keeps ${who} quiet. ${score}.`, `No run, tidy from ${bowler}. ${score}.`],
        seed
      );
    default:
      return pick(
        [
          `${ball.runsBat} run${ball.runsBat > 1 ? 's' : ''} for ${who} off ${bowler}. ${score}.`,
          `Worked away, ${ball.runsBat} to ${who}. ${score}.`,
        ],
        seed
      );
  }
}

const SYSTEM = `You are a cricket commentator for Krikbuzz Live.
Write ONE punchy line (max 18 words) about the single delivery in the JSON.
Rules:
- Use ONLY numbers present in the JSON. Never invent stats or player names.
- No hashtags, no emojis, no quotes, no preamble. Output the line only.`;

export function ballPrompt(ball) {
  // Whitelisted fields only: the model literally cannot see anything else.
  return JSON.stringify({
    batter: ball.batter,
    bowler: ball.bowler,
    runsOffBat: ball.runsBat,
    extras: ball.extras,
    extraType: ball.extraType,
    wicket: ball.wicket,
    wicketType: ball.wicketType,
    over: ball.over,
    ballInOver: ball.ball,
    score: ball.score,
  });
}

export function isAiEnabled() {
  return llmEnabled();
}

/**
 * Fire-and-forget AI commentary. `onReady(seq, text)` broadcasts the upgrade.
 * A failure here can never block or break ball delivery.
 */
export function requestCommentary(ball, { onReady } = {}) {
  if (!llmEnabled()) return;
  const facts = JSON.parse(ballPrompt(ball));
  generate({ system: SYSTEM, user: ballPrompt(ball), timeoutMs: 2500 })
    .then((raw) => {
      const text = cleanLine(raw);
      if (!text || looksLikeRefusalOrLeak(text) || text.length > 160) return;
      if (!isGrounded(text, { ...facts, runs_total: ball.runs, seq: ball.seq })) {
        console.warn('[commentary] dropped ungrounded line:', text);
        return;
      }
      setCommentary(ball.seq, text, 'ai');
      onReady?.(ball.seq, text);
    })
    .catch(() => {});
}

export default { templateCommentary, requestCommentary };
