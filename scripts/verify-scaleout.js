/**
 * G1 proof: two API/WebSocket instances, one shared Redis-compatible bus, one
 * shared database. A ball bowled on instance A must reach fans connected to B.
 *
 *   node scripts/verify-scaleout.js
 */
import { spawn } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { WebSocket } from 'ws';

const ROOT = path.resolve(import.meta.dirname, '..');
const DB = path.join(os.tmpdir(), `krikbuzz-scale-${crypto.randomUUID()}.sqlite`);
const REDIS_PORT = 6399;
const A = 8081;
const B = 8082;
const children = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function launch(name, cmd, args, env = {}) {
  const child = spawn(cmd, args, {
    cwd: ROOT,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout.on('data', (d) => process.stdout.write(`[${name}] ${d}`));
  child.stderr.on('data', (d) => process.stderr.write(`[${name}!] ${d}`));
  children.push(child);
  return child;
}

async function waitForHttp(port, tries = 60) {
  for (let i = 0; i < tries; i += 1) {
    try {
      const res = await fetch(`http://127.0.0.1:${port}/api/health`);
      if (res.ok) return;
    } catch {
      /* not up yet */
    }
    await sleep(250);
  }
  throw new Error(`instance on ${port} never became healthy`);
}

async function socket(port, since) {
  const ws = new WebSocket(`ws://127.0.0.1:${port}/ws?matchId=demo&since=${since}`);
  const balls = [];
  ws.on('message', (raw) => {
    const msg = JSON.parse(String(raw));
    if (msg.type === 'ball') balls.push(msg);
  });
  await new Promise((resolve, reject) => {
    ws.on('open', resolve);
    ws.on('error', reject);
  });
  return { ws, balls, close: () => ws.close() };
}

async function main() {
  console.log('starting dev-redis…');
  launch('redis', 'node', ['scripts/dev-redis.js', String(REDIS_PORT)]);
  await sleep(700);

  const shared = {
    DB_PATH: DB,
    REDIS_URL: `redis://127.0.0.1:${REDIS_PORT}`,
    JWT_SECRET: 'scaleout-secret',
    SIM_ENABLED: 'false',
    ADMIN_EMAILS: 'admin@krikbuzz.test',
    ADMIN_PASSWORD: 'admin-password',
    LLM_PROVIDER: 'none',
  };
  console.log('starting instance A (:8081) and B (:8082)…');
  launch('A', 'node', ['server/src/index.js'], { ...shared, PORT: String(A) });
  launch('B', 'node', ['server/src/index.js'], { ...shared, PORT: String(B) });
  await Promise.all([waitForHttp(A), waitForHttp(B)]);

  const card = await (await fetch(`http://127.0.0.1:${A}/api/matches/demo/scorecard`)).json();
  const since = card.lastSeq || 0;
  console.log(`both instances healthy, last seq = ${since}`);

  // 6 fans on A, 6 fans on B — every one of them must see the next ball
  const fansA = await Promise.all(Array.from({ length: 6 }, () => socket(A, since)));
  const fansB = await Promise.all(Array.from({ length: 6 }, () => socket(B, since)));
  await sleep(500);

  const login = await fetch(`http://127.0.0.1:${A}/api/auth/login`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ email: 'admin@krikbuzz.test', password: 'admin-password' }),
  }).then((r) => r.json());

  const tick = await fetch(`http://127.0.0.1:${A}/api/matches/demo/simulate`, {
    method: 'POST',
    headers: { authorization: `Bearer ${login.token}` },
  }).then((r) => r.json());
  const bowled = tick.ball?.seq;
  console.log(`ball ${bowled} bowled on instance A`);

  await sleep(1200);
  const receivedA = fansA.filter((f) => f.balls.some((b) => b.seq === bowled)).length;
  const receivedB = fansB.filter((f) => f.balls.some((b) => b.seq === bowled)).length;
  [...fansA, ...fansB].forEach((f) => f.close());

  console.log(`\nfans on A that received ball ${bowled}: ${receivedA}/6`);
  console.log(`fans on B that received ball ${bowled}: ${receivedB}/6  ← cross-instance via Redis`);
  const ok = receivedA === 6 && receivedB === 6;
  console.log(ok ? '✅ PASS — Redis pub/sub fans out across instances' : '❌ FAIL — cross-instance fan-out broken');
  return ok;
}

function cleanup() {
  for (const child of children) {
    try {
      child.kill('SIGTERM');
    } catch {
      /* ignore */
    }
  }
  try {
    fs.rmSync(DB, { force: true });
    fs.rmSync(`${DB}-wal`, { force: true });
    fs.rmSync(`${DB}-shm`, { force: true });
  } catch {
    /* ignore */
  }
}

main()
  .then((ok) => {
    cleanup();
    process.exit(ok ? 0 : 1);
  })
  .catch((err) => {
    console.error('scale-out verification failed:', err.message);
    cleanup();
    process.exit(1);
  });
