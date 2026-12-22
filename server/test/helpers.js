// In-process test harness: fresh SQLite file, simulator paused, real HTTP + WS.
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import crypto from 'node:crypto';

export async function boot({ simEnabled = false, aiEnabled = false } = {}) {
  process.env.DB_PATH = path.join(os.tmpdir(), `krikbuzz-test-${crypto.randomUUID()}.sqlite`);
  process.env.JWT_SECRET = 'test-secret';
  process.env.SIM_ENABLED = String(simEnabled);
  process.env.ADMIN_EMAILS = 'admin@krikbuzz.test';
  process.env.ADMIN_PASSWORD = 'admin-password';
  process.env.LLM_PROVIDER = 'none'; // deterministic path only: no network in tests

  const { createApp } = await import('../src/app.js');
  const { createHub } = await import('../src/ws/hub.js');
  const { createBus } = await import('../src/ws/pubsub.js');
  const { createSimulator } = await import('../src/services/simulator.js');
  const { seedAdmin } = await import('../src/seed.js');

  const bus = createBus({ redisUrl: '' });
  await bus.init();
  const server = http.createServer();
  const hub = createHub({ server, bus });
  hub.busName = bus.name;
  const simulator = createSimulator({ hub, aiEnabled });
  simulator.setupMatch();
  seedAdmin();
  server.on('request', createApp({ hub, simulator }));

  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;

  const api = async (pathname, { method = 'GET', body, token, headers = {} } = {}) => {
    const res = await fetch(base + pathname, {
      method,
      headers: {
        ...(body ? { 'content-type': 'application/json' } : {}),
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    let data = null;
    try {
      data = await res.json();
    } catch {
      data = null;
    }
    return { status: res.status, data };
  };

  const signup = async (name = 'Fan One', email) => {
    const res = await api('/api/auth/signup', {
      method: 'POST',
      body: { email: email || `${crypto.randomUUID()}@krikbuzz.test`, password: 'password123', name },
    });
    return res;
  };

  const close = async () => {
    simulator.stop();
    hub.close();
    bus.close();
    await new Promise((r) => server.close(r));
    const { closeDb } = await import('../src/db.js');
    closeDb();
  };

  return { base, wsBase: `ws://127.0.0.1:${port}`, api, signup, server, hub, simulator, bus, close };
}

/** Bowl `n` deliveries straight away (simulator paused in tests). */
export async function bowlN(simulator, n) {
  const balls = [];
  for (let i = 0; i < n; i += 1) {
    const ball = await simulator.tick();
    if (ball) balls.push(ball);
  }
  return balls;
}

export async function waitFor(fn, { timeout = 4000, interval = 25 } = {}) {
  const start = Date.now();
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() - start > timeout) throw new Error('waitFor timed out');
    await new Promise((r) => setTimeout(r, interval));
  }
}
