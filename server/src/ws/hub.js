// The WebSocket hub. One job: every delivery reaches every fan of that match.
//
// Reconnect contract (M3): a client opens /ws?matchId=demo&since=<lastSeq>.
//   1. the socket is registered immediately in "replaying" mode, buffering anything
//      the bus delivers while we read history — so no ball can slip through the gap
//   2. history after <lastSeq> is sent first, in seq order
//   3. the buffer is flushed with a seq > lastSeq filter (dedupe), then the socket
//      goes live
import { WebSocketServer } from 'ws';
import { getBallsSince } from '../services/store.js';

const json = (obj) => JSON.stringify(obj);

export function createHub({ server, bus, path = '/ws' }) {
  const wss = new WebSocketServer({ server, path, maxPayload: 64 * 1024 });
  const clients = new Map();

  const send = (client, payload) => {
    if (client.ws.readyState !== 1) return false;
    try {
      client.ws.send(payload);
      return true;
    } catch {
      return false;
    }
  };

  wss.on('connection', (ws, req) => {
    let url;
    try {
      url = new URL(req.url, 'http://localhost');
    } catch {
      ws.close(1008, 'bad url');
      return;
    }
    if (url.pathname !== path) {
      ws.close(1008, 'bad path');
      return;
    }
    const matchId = url.searchParams.get('matchId') || 'demo';
    const since = Math.max(0, Number(url.searchParams.get('since')) || 0);

    const client = { ws, matchId, since, lastSeq: since, replaying: true, buffer: [], alive: true };
    clients.set(ws, client);

    ws.on('pong', () => {
      client.alive = true;
    });
    ws.on('close', () => clients.delete(ws));
    ws.on('error', () => clients.delete(ws));
    ws.on('message', (raw) => {
      try {
        const msg = JSON.parse(String(raw));
        if (msg?.type === 'ping') send(client, json({ type: 'pong', t: Date.now() }));
      } catch {
        /* ignore garbage frames */
      }
    });

    send(client, json({ type: 'hello', matchId, since, serverTime: Date.now() }));

    // 2) replay every missed ball, in order, before any live message
    const missed = getBallsSince(matchId, since, 5000);
    for (const ball of missed) {
      if (!send(client, json({ type: 'ball', ...ball, replay: true }))) break;
      if (ball.seq > client.lastSeq) client.lastSeq = ball.seq;
    }
    send(client, json({ type: 'replay_complete', matchId, lastSeq: client.lastSeq, count: missed.length }));

    // 3) go live and flush whatever arrived while we were replaying
    client.replaying = false;
    for (const evt of client.buffer) deliver(client, evt);
    client.buffer = [];
  });

  function deliver(client, event) {
    if (client.replaying) {
      client.buffer.push(event);
      return;
    }
    if (!event || event.type === 'noop') return;
    if (event.matchId && event.matchId !== client.matchId) return;
    // dedupe: never send the same delivery twice (history vs live race)
    if (event.ball && event.ball.seq <= client.lastSeq) return;

    // Contract wire shape: the ball's fields live at the top level of the frame,
    // so every message has "type":"ball" and an increasing integer "seq".
    const payload = event.ball
      ? { ...event.ball, type: 'ball', matchId: client.matchId, ...(event.manual ? { manual: true } : {}) }
      : event;

    if (send(client, json(payload))) {
      if (event.ball) client.lastSeq = event.ball.seq;
    }
  }

  // Heartbeat so half-open sockets (phone loses signal) are reaped, which is what
  // makes clients reconnect and hit the replay path.
  const heartbeat = setInterval(() => {
    for (const client of clients.values()) {
      if (!client.alive) {
        client.ws.terminate();
        clients.delete(client.ws);
        continue;
      }
      client.alive = false;
      try {
        client.ws.ping();
      } catch {
        /* ignore */
      }
    }
  }, 30_000);
  heartbeat.unref?.();

  // Subscribe to the bus (memory or Redis). Every instance fans out identically.
  const unsubscribe = bus.subscribe((event) => {
    for (const client of clients.values()) deliver(client, event);
  });

  return {
    wss,
    /** Publish an event to all instances; local clients receive it via the bus echo. */
    broadcast(event) {
      return bus.publish(event);
    },
    stats() {
      const byMatch = {};
      for (const c of clients.values()) byMatch[c.matchId] = (byMatch[c.matchId] || 0) + 1;
      return { connections: clients.size, byMatch };
    },
    close() {
      clearInterval(heartbeat);
      unsubscribe();
      for (const c of clients.values()) c.ws.terminate();
      wss.close();
    },
  };
}

export default createHub;
