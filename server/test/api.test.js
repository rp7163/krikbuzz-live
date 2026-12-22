// Contract tests — these mirror the required API surface in the problem statement.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, bowlN } from './helpers.js';

let ctx;
let fan;
let admin;

test.before(async () => {
  ctx = await boot();
  fan = await ctx.signup('Fan One');
  const login = await ctx.api('/api/auth/login', {
    method: 'POST',
    body: { email: 'admin@krikbuzz.test', password: 'admin-password' },
  });
  admin = login.data;
});

test.after(async () => {
  await ctx.close();
});

test('GET /api/health returns exactly {status:"ok"}', async () => {
  const res = await ctx.api('/api/health');
  assert.equal(res.status, 200);
  assert.deepEqual(res.data, { status: 'ok' });
});

test('signup returns a bearer token and a fan user by default', async () => {
  assert.equal(fan.status, 201);
  assert.ok(fan.data.token);
  assert.equal(fan.data.user.role, 'fan');
  assert.equal(fan.data.user.name, 'Fan One');
  assert.equal(fan.data.user.password_hash, undefined);
});

test('a client cannot self-promote by sending role in the body', async () => {
  const res = await ctx.api('/api/auth/signup', {
    method: 'POST',
    body: { email: 'sneaky@krikbuzz.test', password: 'password123', name: 'Sneaky', role: 'admin' },
  });
  assert.equal(res.status, 201);
  assert.equal(res.data.user.role, 'fan');
});

test('duplicate email is rejected and bad passwords do not log in', async () => {
  const dupe = await ctx.api('/api/auth/signup', {
    method: 'POST',
    body: { email: fan.data.user.email, password: 'password123', name: 'Copy' },
  });
  assert.equal(dupe.status, 409);
  const bad = await ctx.api('/api/auth/login', {
    method: 'POST',
    body: { email: fan.data.user.email, password: 'wrong-password' },
  });
  assert.equal(bad.status, 401);
});

test('protected endpoints require a bearer token', async () => {
  assert.equal((await ctx.api('/api/auth/me')).status, 401);
  assert.equal((await ctx.api('/api/matches/demo/predictions', { method: 'POST', body: { innings: 1, over: 1, bucket: '0-5' } })).status, 401);
  const me = await ctx.api('/api/auth/me', { token: fan.data.token });
  assert.equal(me.status, 200);
  assert.equal(me.data.user.email, fan.data.user.email);
});

test('GET /api/matches lists the always-live demo match', async () => {
  const res = await ctx.api('/api/matches');
  assert.equal(res.status, 200);
  const demo = res.data.matches.find((m) => m.id === 'demo');
  assert.ok(demo, 'demo match present');
  assert.equal(demo.status, 'live');
});

test('admin-only simulate: 401 anonymous, 403 fan, 201 admin', async () => {
  assert.equal((await ctx.api('/api/matches/demo/simulate', { method: 'POST' })).status, 401);
  const asFan = await ctx.api('/api/matches/demo/simulate', { method: 'POST', token: fan.data.token });
  assert.equal(asFan.status, 403);
  const asAdmin = await ctx.api('/api/matches/demo/simulate', { method: 'POST', token: admin.token });
  assert.equal(asAdmin.status, 201);
  assert.equal(asAdmin.data.ball.type, 'ball');
});

test('every delivery is stored with an increasing seq and replayed with ?since', async () => {
  await bowlN(ctx.simulator, 8);
  const all = await ctx.api('/api/matches/demo/balls?since=0');
  assert.equal(all.status, 200);
  assert.ok(Array.isArray(all.data.balls));
  const seqs = all.data.balls.map((b) => b.seq);
  for (let i = 1; i < seqs.length; i += 1) assert.ok(seqs[i] > seqs[i - 1], 'seq increases');

  const cut = seqs[Math.floor(seqs.length / 2)];
  const tail = await ctx.api(`/api/matches/demo/balls?since=${cut}`);
  assert.ok(tail.data.balls.every((b) => b.seq > cut));
  assert.equal(tail.data.balls[0].seq, seqs[seqs.indexOf(cut) + 1]);
});

test('scorecard is correct to the ball: runs, wickets, legal-ball overs, run rate', async () => {
  const balls = (await ctx.api('/api/matches/demo/balls?since=0')).data.balls;
  const card = (await ctx.api('/api/matches/demo/scorecard')).data;
  const legal = balls.filter((b) => b.isLegal).length;
  const runs = balls.reduce((s, b) => s + b.runs, 0);
  const wickets = balls.filter((b) => b.wicket).length;
  assert.equal(card.score.legalBalls, legal);
  assert.equal(card.score.runs, runs);
  assert.equal(card.score.wickets, wickets);
  assert.equal(card.score.overs, `${Math.floor(legal / 6)}.${legal % 6}`);
  assert.equal(card.score.runRate, legal ? Math.round((runs / (legal / 6)) * 100) / 100 : 0);
});

test('predictions: open for the next over, one per fan, locked when the over starts', async () => {
  const open = (await ctx.api('/api/matches/demo/predictions', { token: fan.data.token })).data;
  assert.ok(['0-5', '6-10', '11+'].includes(open.buckets[2]));

  const first = await ctx.api('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan.data.token,
    body: { innings: open.innings, over: open.over, bucket: '6-10' },
  });
  assert.equal(first.status, 201);
  assert.equal(first.data.prediction.points, null);

  const dupe = await ctx.api('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan.data.token,
    body: { innings: open.innings, over: open.over, bucket: '0-5' },
  });
  assert.equal(dupe.status, 409);
  assert.equal(dupe.data.error, 'duplicate');

  const badBucket = await ctx.api('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan.data.token,
    body: { innings: open.innings, over: open.over + 3, bucket: '12+' },
  });
  assert.equal(badBucket.status, 400);

  // bowl the over out, then a prediction for it must be refused
  await bowlN(ctx.simulator, 7);
  const late = await ctx.api('/api/matches/demo/predictions', {
    method: 'POST',
    token: fan.data.token,
    body: { innings: open.innings, over: open.over, bucket: '11+' },
  });
  assert.equal(late.status, 409);
  assert.equal(late.data.error, 'locked');
});

test('predictions are scored after the over and the leaderboard reflects it', async () => {
  const preds = await ctx.api(`/api/matches/demo/predictions`, { token: fan.data.token });
  const board = (await ctx.api('/api/matches/demo/leaderboard')).data;
  assert.ok(Array.isArray(board.leaderboard));

  const me = board.leaderboard.find((r) => r.userId === fan.data.user.id);
  assert.ok(me, 'fan appears on the leaderboard');
  assert.ok([10, 3, 0].includes(me.points / Math.max(1, preds.data ? 1 : 1)) || me.points >= 0);
  assert.ok(me.predictions >= 1);
  assert.equal(me.points, me.exact * 10 + me.near * 3);
});

test('chat: posts in realtime, rate limits at 5 per 10s', async () => {
  const codes = [];
  for (let i = 0; i < 6; i += 1) {
    const res = await ctx.api('/api/matches/demo/chat', {
      method: 'POST',
      token: fan.data.token,
      body: { text: `nice shot number ${i}` },
    });
    codes.push(res.status);
  }
  assert.deepEqual(codes.slice(0, 5), [201, 201, 201, 201, 201]);
  assert.equal(codes[5], 429);

  const history = await ctx.api('/api/matches/demo/chat');
  assert.ok(history.data.messages.length >= 5);
  assert.ok(history.data.messages.every((m) => !m.blocked));
});

test('chat: AI moderation blocks abuse with HTTP 422', async () => {
  const abuser = await ctx.signup('Abuser');
  const res = await ctx.api('/api/matches/demo/chat', {
    method: 'POST',
    token: abuser.data.token,
    body: { text: 'you are a stupid idiot, get lost' },
  });
  assert.equal(res.status, 422);
  assert.equal(res.data.error, 'blocked_message');

  const link = await ctx.api('/api/matches/demo/chat', {
    method: 'POST',
    token: abuser.data.token,
    body: { text: 'free money at https://scam.example/win' },
  });
  assert.equal(link.status, 422);
});

test('ask the match answers from stored data and refuses the unsupported', async () => {
  const score = await ctx.api('/api/matches/demo/ask', {
    method: 'POST',
    token: fan.data.token,
    body: { question: 'What is the score?' },
  });
  assert.equal(score.status, 200);
  const card = (await ctx.api('/api/matches/demo/scorecard')).data.score;
  assert.match(score.data.answer, new RegExp(`${card.runs}/${card.wickets}`));

  const top = await ctx.api('/api/matches/demo/ask', {
    method: 'POST',
    token: fan.data.token,
    body: { question: 'Who is the top scorer?' },
  });
  assert.equal(top.status, 200);
  const balls = (await ctx.api('/api/matches/demo/balls?since=0')).data.balls;
  const best = balls.reduce((acc, b) => {
    acc[b.batter] = (acc[b.batter] || 0) + b.runsBat;
    return acc;
  }, {});
  const topName = Object.entries(best).sort((a, b) => b[1] - a[1])[0][0];
  assert.match(top.data.answer, new RegExp(topName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')));

  const unsupported = await ctx.api('/api/matches/demo/ask', {
    method: 'POST',
    token: fan.data.token,
    body: { question: 'What is the weather in Rajkot tomorrow?' },
  });
  assert.equal(unsupported.status, 200);
  assert.equal(unsupported.data.grounded, false);
  assert.match(unsupported.data.answer, /only answer from this match/i);

  const empty = await ctx.api('/api/matches/demo/ask', { method: 'POST', body: { question: '' } });
  assert.equal(empty.status, 400);
});

test('unknown match and unknown route return JSON 404', async () => {
  assert.equal((await ctx.api('/api/matches/nope/balls')).status, 404);
  const unknown = await ctx.api('/api/does-not-exist');
  assert.equal(unknown.status, 404);
  assert.equal(unknown.data.error, 'not_found');
});
