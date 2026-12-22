// G2 + the demo loop: an innings must close cleanly, the summary must arrive with
// exactly 3 highlights, the teams must swap, and the second innings must start.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, waitFor } from './helpers.js';

let ctx;

test.before(async () => {
  ctx = await boot({ aiEnabled: true });
});

test.after(async () => {
  await ctx.close();
});

test('an innings ends, the AI summary lands with 3 highlights, innings 2 starts', async () => {
  const before = (await ctx.api('/api/matches/demo/scorecard')).data;
  assert.equal(before.score.innings, 1);

  // Bowl until the innings closes (wides do not count, so allow headroom).
  let closed = false;
  for (let i = 0; i < 320 && !closed; i += 1) {
    await ctx.simulator.tick();
    const card = (await ctx.api('/api/matches/demo/scorecard')).data;
    closed = card.innings.some((inn) => inn.innings === 1 && inn.status === 'complete');
  }
  assert.ok(closed, 'innings 1 completed');

  const summary = await waitFor(async () => {
    const res = await ctx.api('/api/matches/demo/summary');
    return res.data.summary ? res.data : null;
  }, { timeout: 6000 });

  assert.equal(summary.highlights.length, 3);
  assert.match(summary.summary, /overs|runs/i);
  // every number in the generated summary comes from stored data
  const card = (await ctx.api('/api/matches/demo/scorecard')).data;
  const first = card.innings.find((i) => i.innings === 1);
  assert.match(summary.summary, new RegExp(String(first.runs)));

  // the demo loop moves on to the second innings with the teams swapped
  const next = await waitFor(async () => {
    const res = await ctx.api('/api/matches/demo/scorecard');
    const live = res.data.score;
    return live && live.innings === 2 ? res.data : null;
  }, { timeout: 8000 });
  assert.equal(next.score.battingTeam, first.bowlingTeam);
  assert.equal(next.score.bowlingTeam, first.battingTeam);
});

test('after the second innings the demo match loops into a new instance', async () => {
  const startCard = (await ctx.api('/api/matches/demo/scorecard')).data;
  const instance = (await ctx.api('/api/matches')).data.matches.find((m) => m.id === 'demo').instance;

  let looped = false;
  for (let i = 0; i < 340 && !looped; i += 1) {
    await ctx.simulator.tick();
    const match = (await ctx.api('/api/matches')).data.matches.find((m) => m.id === 'demo');
    looped = match.instance > instance;
  }
  assert.ok(looped, 'demo match restarted as a new instance');

  const after = (await ctx.api('/api/matches/demo/scorecard')).data;
  assert.equal(after.score.innings, 1, 'new instance starts at innings 1');
  assert.ok(after.lastSeq > startCard.lastSeq, 'seq keeps increasing across the loop');
});
