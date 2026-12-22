// The always-live demo match (id: "demo").
// - one delivery every 1.6-2.4s (contract: at least one every 3s), forever
// - 2 innings of 20 overs each, then a brand new match instance, looping
// - resumable: state is rebuilt from the database, so a sleeping free-tier
//   instance wakes up and carries on without corrupting the scorecard
import config from '../config.js';
import { getDb } from '../db.js';
import {
  createInnings,
  currentInnings,
  ensureMatch,
  getMatch,
  recordBall,
  saveInningsSummary,
  scorecardOf,
} from './store.js';
import { buildInningsSummary } from './ai/summary.js';
import { requestCommentary, templateCommentary } from './ai/commentary.js';
import { setCommentary } from './store.js';
import { isInningsOver } from '../lib/cricket.js';

const TEAMS = {
  A: {
    name: 'Gujarat Titans',
    short: 'GT',
    batters: ['A. Rathod', 'S. Vaghela', 'K. Menon', 'D. Pillai', 'R. Jadeja', 'M. Chauhan', 'T. Bose', 'N. Ansari', 'P. Desai', 'Y. Solanki', 'J. Thakkar'],
    bowlers: ['M. Pathan', 'A. Kumar', 'S. Iyer', 'R. Bhatt', 'V. Naik'],
  },
  B: {
    name: 'Rajasthan Royals',
    short: 'RR',
    batters: ['V. Sharma', 'H. Kulkarni', 'A. Bhattia', 'G. Rane', 'S. Qureshi', 'P. Mehta', 'D. Rawat', 'T. Fernandes', 'K. Joshi', 'L. Dsouza', 'N. Panchal'],
    bowlers: ['S. Ashwin', 'J. Unadkat', 'K. Sen', 'A. Choudhary', 'M. Siraj'],
  },
};

const OUTCOMES = [
  { runs: 0, weight: 33 },
  { runs: 1, weight: 29 },
  { runs: 2, weight: 9 },
  { runs: 3, weight: 1 },
  { runs: 4, weight: 12 },
  { runs: 6, weight: 5 },
];
const EXTRA_CHANCE = 0.05; // wide or no-ball
const WICKET_CHANCE = 0.042;
const WICKET_TYPES = ['bowled', 'caught', 'lbw', 'caught', 'bowled', 'run out', 'stumped'];
const TOTAL_WEIGHT = OUTCOMES.reduce((s, o) => s + o.weight, 0);

const rnd = () => Math.random();

function pickRuns() {
  let r = rnd() * TOTAL_WEIGHT;
  for (const o of OUTCOMES) {
    r -= o.weight;
    if (r <= 0) return o.runs;
  }
  return 1;
}

/** Who is on strike. Rebuilt from the innings aggregate after a restart. */
const crease = { key: null, striker: 0, nonStriker: 1, next: 2 };

function initCrease(innings) {
  const key = `${innings.match_id}:${innings.instance}:${innings.innings_no}`;
  if (crease.key === key) return;
  const w = innings.wickets;
  crease.key = key;
  crease.striker = Math.min(10, w + 1);
  crease.nonStriker = Math.min(10, w);
  crease.next = Math.min(10, w + 2);
}

/** Apply cricket's strike-rotation rules after a delivery. */
function advanceCrease(delivery, legalBefore) {
  if (delivery.wicket) {
    crease.striker = crease.next;
    crease.next = Math.min(10, crease.next + 1);
  } else if (delivery.runsBat % 2 === 1) {
    [crease.striker, crease.nonStriker] = [crease.nonStriker, crease.striker];
  }
  if (legalBefore && (legalBefore + 1) % 6 === 0) {
    [crease.striker, crease.nonStriker] = [crease.nonStriker, crease.striker];
  }
}

/** Fictional-but-realistic delivery: randomness + the live crease state. */
function makeDelivery(innings) {
  const batting = innings.batting_team === TEAMS.A.name ? TEAMS.A : TEAMS.B;
  const bowling = innings.bowling_team === TEAMS.A.name ? TEAMS.A : TEAMS.B;
  const overNo = Math.floor(innings.legal_balls / 6) + 1;
  initCrease(innings);
  const batter = batting.batters[crease.striker];
  const bowler = bowling.bowlers[(overNo - 1) % bowling.bowlers.length];

  if (rnd() < EXTRA_CHANCE) {
    const isWide = rnd() < 0.6;
    return {
      batter,
      bowler,
      runsBat: 0,
      extras: 1,
      extraType: isWide ? 'wide' : 'no ball',
      wicket: false,
      isLegal: false,
    };
  }

  if (rnd() < WICKET_CHANCE) {
    const type = WICKET_TYPES[Math.floor(rnd() * WICKET_TYPES.length)];
    return { batter, bowler, runsBat: 0, extras: 0, wicket: true, wicketType: type, isLegal: true };
  }

  return { batter, bowler, runsBat: pickRuns(), extras: 0, wicket: false, isLegal: true };
}

export function createSimulator({ hub, aiEnabled = true }) {
  let timer = null;
  let running = false;
  let ticking = false;

  function setupMatch() {
    const match = ensureMatch({
      id: config.demoMatchId,
      name: 'Gujarat Titans vs Rajasthan Royals — Krikbuzz Live Demo',
      teamA: TEAMS.A.name,
      teamB: TEAMS.B.name,
      venue: 'Narendra Modi Stadium, Ahmedabad',
    });
    if (!currentInnings(match.id, match.instance)) {
      createInnings({
        matchId: match.id,
        instance: match.instance,
        inningsNo: 1,
        battingTeam: TEAMS.A.name,
        bowlingTeam: TEAMS.B.name,
      });
    }
    return getMatch(match.id);
  }

  /** Handle innings/match transition after the last ball of an innings. */
  async function transition(match, completedInnings) {
    const db = getDb();
    if (completedInnings.innings_no === 1) {
      createInnings({
        matchId: match.id,
        instance: match.instance,
        inningsNo: 2,
        battingTeam: completedInnings.bowling_team,
        bowlingTeam: completedInnings.batting_team,
      });
      hub.broadcast({
        type: 'innings_start',
        matchId: match.id,
        innings: 2,
        battingTeam: completedInnings.bowling_team,
        bowlingTeam: completedInnings.batting_team,
        target: completedInnings.runs + 1,
      });
    } else {
      // loop forever: new instance of the demo match, seq keeps increasing
      const nextInstance = match.instance + 1;
      db.prepare('UPDATE matches SET instance = ?, status = ? WHERE id = ?').run(
        nextInstance,
        'live',
        match.id
      );
      createInnings({
        matchId: match.id,
        instance: nextInstance,
        inningsNo: 1,
        battingTeam: TEAMS.A.name,
        bowlingTeam: TEAMS.B.name,
      });
      hub.broadcast({
        type: 'match_start',
        matchId: match.id,
        instance: nextInstance,
        name: match.name,
        battingTeam: TEAMS.A.name,
        bowlingTeam: TEAMS.B.name,
      });
    }

    // G2: innings summary + 3 highlights, generated off the hot path
    if (aiEnabled) {
      buildInningsSummary(match.id, match.instance, completedInnings.innings_no)
        .then((res) => {
          saveInningsSummary(res.inningsId, res.summary, res.highlights);
          hub.broadcast({
            type: 'innings_summary',
            matchId: match.id,
            innings: completedInnings.innings_no,
            summary: res.summary,
            highlights: res.highlights,
            source: res.source,
          });
        })
        .catch((e) => console.warn('[sim] summary failed:', e.message));
    }
  }

  /** Bowl exactly one delivery. Used by the loop and by POST /simulate (admin). */
  async function tick({ manual = false } = {}) {
    if (ticking) return null;
    ticking = true;
    try {
      const match = setupMatch();
      let innings = currentInnings(match.id, match.instance);
      if (!innings) return null;
      if (innings.status !== 'live' || isInningsOver({ legalBalls: innings.legal_balls, wickets: innings.wickets })) {
        await transition(match, innings);
        return null;
      }

      const legalBefore = innings.legal_balls;
      const delivery = makeDelivery(innings);
      const { ball, events } = recordBall({
        matchId: match.id,
        isLegal: delivery.isLegal,
        runsBat: delivery.runsBat,
        extras: delivery.extras,
        extraType: delivery.extraType,
        wicket: delivery.wicket,
        wicketType: delivery.wicketType,
        batter: delivery.batter,
        bowler: delivery.bowler,
      });

      advanceCrease(delivery, delivery.isLegal ? legalBefore : 0);

      // 1) deterministic commentary immediately, so the feed is never waiting on AI
      const line = templateCommentary(ball);
      setCommentary(ball.seq, line, 'rules');
      ball.commentary = line;
      ball.commentarySource = 'rules';

      // 2) fan out the ball first — this is the latency-critical path
      hub.broadcast({ type: 'ball', matchId: match.id, ball, manual });

      // 3) AI upgrades, strictly after the ball has been delivered
      if (aiEnabled) {
        requestCommentary(ball, {
          onReady: (seq, text) =>
            hub.broadcast({ type: 'commentary', matchId: match.id, seq, text, source: 'ai' }),
          // don't spend free-tier LLM quota on an empty stadium
          isWatched: () => (hub.stats?.().connections || 0) > 0,
        });
      }

      for (const evt of events) {
        hub.broadcast({ ...evt, type: evt.event, manual });
        if (evt.event === 'innings_complete') {
          const inn = getDb()
            .prepare('SELECT * FROM innings WHERE match_id = ? AND instance = ? AND innings_no = ?')
            .get(match.id, match.instance, evt.innings);
          // transition on the *next* tick keeps the loop simple and non-reentrant
          setTimeout(() => transition(getMatch(match.id), inn).catch(() => {}), 1200);
        }
      }
      return ball;
    } catch (err) {
      console.warn('[sim] tick failed:', err.message);
      return null;
    } finally {
      ticking = false;
    }
  }

  function schedule() {
    const delay = config.simMinMs + Math.random() * Math.max(0, config.simMaxMs - config.simMinMs);
    timer = setTimeout(async () => {
      if (!running) return;
      await tick();
      if (running) schedule();
    }, delay);
    timer.unref?.();
  }

  return {
    start() {
      if (running) return;
      setupMatch();
      running = true;
      schedule();
      console.log(`[sim] demo match running (${config.simMinMs}-${config.simMaxMs}ms per ball)`);
    },
    stop() {
      running = false;
      if (timer) clearTimeout(timer);
      timer = null;
    },
    tick,
    setupMatch,
    get scorecard() {
      const m = getMatch(config.demoMatchId);
      return m ? scorecardOf(m) : null;
    },
  };
}

export default createSimulator;
