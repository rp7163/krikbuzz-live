// M3: WebSocket fan-out, replay-on-reconnect, ordering, and chat delivery.
import test from 'node:test';
import assert from 'node:assert/strict';
import { WebSocket } from 'ws';
import { boot, bowlN, waitFor } from './helpers.js';

let ctx;

test.before(async () => {
  ctx = await boot();
  await bowlN(ctx.simulator, 6);
});

test.after(async () => {
  await ctx.close();
});

/** Connect and buffer every frame; resolves once `predicate` is satisfied. */
function connect({ since = 0, matchId = 'demo' } = {}) {
  const ws = new WebSocket(`${ctx.wsBase}/ws?matchId=${matchId}&since=${since}`);
  const frames = [];
  const waiters = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    frames.push(msg);
    for (const w of [...waiters]) {
      if (w.predicate(msg)) {
        waiters.splice(waiters.indexOf(w), 1);
        w.resolve(msg);
      }
    }
  });
  const next = (predicate, timeout = 4000) =>
    new Promise((resolve, reject) => {
      const hit = frames.find(predicate);
      if (hit) return resolve(hit);
      const timer = setTimeout(() => reject(new Error('ws timeout')), timeout);
      waiters.push({ predicate, resolve: (m) => (clearTimeout(timer), resolve(m)) });
    });
  const open = new Promise((resolve, reject) => {
    ws.once('open', resolve);
    ws.once('error', reject);
  });
  return { ws, frames, next, open, close: () => ws.close() };
}

test('a fresh client gets the greeting and the whole history in seq order', async () => {
  const c = connect({ since: 0 });
  await c.open;
  await c.next((m) => m.type === 'replay_complete');
  const balls = c.frames.filter((m) => m.type === 'ball');
  assert.equal(balls.length, 6);
  assert.deepEqual(balls.map((b) => b.seq), [1, 2, 3, 4, 5, 6]);
  assert.ok(balls.every((b) => b.replay === true));
  c.close();
});

test('a reconnecting client receives only the balls it missed, then live ones', async () => {
  const c = connect({ since: 4 });
  await c.open;
  await c.next((m) => m.type === 'replay_complete');
  const replayed = c.frames.filter((m) => m.type === 'ball').map((b) => b.seq);
  assert.deepEqual(replayed, [5, 6]);

  const [ball] = await bowlN(ctx.simulator, 1);
  const live = await c.next((m) => m.type === 'ball' && m.seq === ball.seq);
  assert.equal(live.seq, 7, 'live ball continues the sequence with no gap');
  assert.equal(live.replay, undefined);
  c.close();
});

test('every ball reaches every connected fan (fan-out, in order)', async () => {
  const clients = Array.from({ length: 10 }, () => connect({ since: 0 }));
  await Promise.all(clients.map((c) => c.open));
  await Promise.all(clients.map((c) => c.next((m) => m.type === 'replay_complete')));

  const before = clients.map((c) => c.frames.filter((m) => m.type === 'ball').length);
  const balls = await bowlN(ctx.simulator, 3);

  for (const [i, c] of clients.entries()) {
    await waitFor(() => c.frames.filter((m) => m.type === 'ball').length >= before[i] + 3, { timeout: 3000 });
    const seqs = c.frames.filter((m) => m.type === 'ball').map((m) => m.seq);
    assert.deepEqual(seqs.slice(-3), balls.map((b) => b.seq));
  }
  clients.forEach((c) => c.close());
});

test('ball fan-out latency stays well under the 1s budget', async () => {
  const c = connect({ since: 0 });
  await c.open;
  await c.next((m) => m.type === 'replay_complete');

  const latencies = [];
  for (let i = 0; i < 5; i += 1) {
    const started = Date.now();
    const [ball] = await bowlN(ctx.simulator, 1);
    await c.next((m) => m.type === 'ball' && m.seq === ball.seq);
    latencies.push(Date.now() - started);
  }
  const worst = Math.max(...latencies);
  assert.ok(worst < 1000, `worst fan-out latency ${worst}ms should be < 1000ms`);
  c.close();
});

test('chat posted over HTTP is pushed to every socket', async () => {
  const fan = await ctx.signup('Chat Fan');
  const c = connect({ since: 0 });
  await c.open;
  await c.next((m) => m.type === 'replay_complete');

  const res = await ctx.api('/api/matches/demo/chat', {
    method: 'POST',
    token: fan.data.token,
    body: { text: 'what a finish this is' },
  });
  assert.equal(res.status, 201);
  const msg = await c.next((m) => m.type === 'chat');
  assert.equal(msg.message.text, 'what a finish this is');
  assert.equal(msg.message.name, 'Chat Fan');
  c.close();
});

test('over completion is broadcast with the scoring bucket', async () => {
  const c = connect({ since: 0 });
  await c.open;
  await c.next((m) => m.type === 'replay_complete');
  await bowlN(ctx.simulator, 6); // guarantees at least one over boundary
  const over = await c.next((m) => m.type === 'over_complete', 6000);
  assert.ok(['0-5', '6-10', '11+'].includes(over.bucket));
  assert.ok(Number.isInteger(over.runs));
  c.close();
});
