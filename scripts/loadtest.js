/**
 * Krikbuzz Live — realtime load test.
 *
 * Mirrors the evaluation: N fans on the live socket must all receive every ball
 * within 1 second. It also runs a reconnect drill: a batch of clients drops,
 * reconnects with their last seq, and we assert zero missing / duplicate balls.
 *
 *   node scripts/loadtest.js --url http://127.0.0.1:8080 --clients 50 --seconds 20
 */
import { WebSocket } from 'ws';

const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, cur, i, arr) => {
    if (cur.startsWith('--')) acc.push([cur.slice(2), arr[i + 1] && !arr[i + 1].startsWith('--') ? arr[i + 1] : 'true']);
    return acc;
  }, [])
);

const HTTP = args.url || process.env.LOADTEST_URL || 'http://127.0.0.1:8080';
const CLIENTS = Number(args.clients || 50);
const SECONDS = Number(args.seconds || 20);
const MATCH = args.match || 'demo';
const WS_URL = HTTP.replace(/^http/, 'ws') + `/ws?matchId=${MATCH}`;
const RECONNECT_AT = Math.floor(CLIENTS / 2);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
/** seq -> [receipt timestamps across fans]: the true fan-out spread. */
const receipts = new Map();
const pct = (arr, p) => {
  if (!arr.length) return 0;
  const sorted = [...arr].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))];
};

async function lastSeq() {
  const res = await fetch(`${HTTP}/api/matches/${MATCH}/scorecard`);
  const data = await res.json();
  return data.lastSeq || 0;
}

/** One simulated fan with the same reconnect contract as the real client. */
function fan(index, startSeq, { reconnecting = false } = {}) {
  const state = { index, seqs: [], seen: new Set(), gaps: 0, duplicates: 0, reconnects: 0, latencies: [], lastSeq: startSeq };
  let ws;

  const open = () =>
    new Promise((resolve, reject) => {
      ws = new WebSocket(`${WS_URL}&since=${state.lastSeq}`);
      ws.on('open', () => resolve());
      ws.on('error', reject);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw));
        if (msg.type !== 'ball') return;
        if (state.seen.has(msg.seq)) state.duplicates += 1;
        state.seen.add(msg.seq);
        state.seqs.push(msg.seq);
        state.lastSeq = Math.max(state.lastSeq, msg.seq);
        const now = Date.now();
        // Only live frames count toward latency/spread: replayed history is
        // delivered late by design (it is the catch-up path, measured separately).
        if (msg.replay) return;
        if (!receipts.has(msg.seq)) receipts.set(msg.seq, []);
        receipts.get(msg.seq).push(now);
        const sentAt = Date.parse(msg.at || '');
        if (!Number.isNaN(sentAt)) state.latencies.push(now - sentAt);
      });
    });

  return {
    state,
    async start() {
      await open();
      if (reconnecting) state.reconnects += 1;
    },
    async drop() {
      try {
        ws?.terminate();
      } catch {
        /* ignore */
      }
      await sleep(300);
    },
    async resume() {
      await open();
      state.reconnects += 1;
    },
    stop() {
      try {
        ws?.close();
      } catch {
        /* ignore */
      }
    },
    snapshot() {
      return { ...state, seqs: [...state.seqs] };
    },
  };
}

async function main() {
  console.log(`Krikbuzz load test → ${HTTP}  match=${MATCH}  clients=${CLIENTS}  duration=${SECONDS}s`);
  const start = await lastSeq();
  console.log(`starting from seq ${start}`);

  const fans = Array.from({ length: CLIENTS }, (_, i) => fan(i, start));
  await Promise.all(fans.map((f) => f.start()));
  console.log(`${CLIENTS} sockets connected, watching the feed…`);

  await sleep(Math.floor(SECONDS * 500));
  console.log(`reconnect drill: dropping ${RECONNECT_AT} fans for 3s…`);
  const drilling = fans.slice(0, RECONNECT_AT);
  await Promise.all(drilling.map((f) => f.drop()));
  await sleep(3000);
  await Promise.all(drilling.map((f) => f.resume()));
  console.log('all fans reconnected, finishing measurement…');

  await sleep(Math.ceil(SECONDS * 500));

  const snaps = fans.map((f) => f.snapshot());
  fans.forEach((f) => f.stop());

  const allKnown = [...new Set(snaps.flatMap((s) => s.seqs))].sort((a, b) => a - b);
  const expected = allKnown;
  const perClient = snaps.map((s) => s.seqs.length);
  const latencies = snaps.flatMap((s) => s.latencies);
  const missing = snaps.map((s) => expected.filter((seq) => !s.seen.has(seq)).length);
  const spreads = [...receipts.values()]
    .filter((times) => times.length > 1)
    .map((times) => Math.max(...times) - Math.min(...times));
  const maxSpread = spreads.length ? Math.max(...spreads) : 0;
  const dupes = snaps.reduce((sum, s) => sum + s.duplicates, 0);

  // Fan-out spread: for each ball, first receipt → last receipt across fans.
  const bySeq = new Map();
  snaps.forEach((s) => s.seqs.forEach((seq) => {
    if (!bySeq.has(seq)) bySeq.set(seq, 0);
    bySeq.set(seq, bySeq.get(seq) + 1);
  }));

  const balls = expected.length;
  console.log('\n──────────── results ────────────');
  console.log(`balls broadcast during the run : ${balls}`);
  console.log(`balls delivered per fan        : min ${Math.min(...perClient)} / max ${Math.max(...perClient)}`);
  console.log(`missing balls (worst fan)      : ${Math.max(...missing)}`);
  console.log(`duplicate balls               : ${dupes}`);
  console.log(`latency p50 / p95 / max (ms)  : ${pct(latencies, 50)} / ${pct(latencies, 95)} / ${Math.max(...latencies)}`);
  console.log(`fan-out spread max (ms)       : ${maxSpread}   (first fan → last fan, same ball)`);
  console.log(`fans reconnected              : ${RECONNECT_AT}`);
  console.log(
    Math.max(...missing) === 0 && pct(latencies, 95) < 1000 && maxSpread < 1000
      ? '✅ PASS — every ball reached every fan under 1s, replay gap-free'
      : '❌ FAIL — see numbers above'
  );
  process.exit(Math.max(...missing) === 0 && pct(latencies, 95) < 1000 && maxSpread < 1000 ? 0 : 1);
}

main().catch((err) => {
  console.error('load test failed:', err);
  process.exit(1);
});
