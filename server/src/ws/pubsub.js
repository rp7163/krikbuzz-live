// Pub/sub bus with two interchangeable backends (G1):
//   memory  - default, single process, zero setup
//   redis   - set REDIS_URL and every hub instance shares every ball
//
// The Redis client is a minimal RESP implementation (~120 lines, no deps) so the
// project has no native/runtime dependency and works against real Redis
// (Render Key Value, Upstash, local docker) *and* the bundled dev server.
import net from 'node:net';
import { EventEmitter } from 'node:events';

export const CHANNEL = 'krikbuzz:fanout';

/* ------------------------------------------------------------ RESP client */

class RespClient {
  constructor(url) {
    const u = new URL(url);
    this.host = u.hostname;
    this.port = Number(u.port || 6379);
    this.password = u.password ? decodeURIComponent(u.password) : null;
    this.buffer = Buffer.alloc(0);
    this.pending = [];
    this.handlers = [];
    this.connected = false;
    this.closing = false;
  }

  connect() {
    return new Promise((resolve, reject) => {
      this.socket = net.createConnection({ host: this.host, port: this.port }, () => {
        this.connected = true;
        resolve();
      });
      this.socket.on('error', (err) => {
        if (!this.connected) reject(err);
        else console.warn('[bus] redis error:', err.message);
      });
      this.socket.on('close', () => {
        this.connected = false;
        if (!this.closing) setTimeout(() => this.connect().catch(() => {}), 1000);
      });
      this.socket.on('data', (chunk) => {
        this.buffer = Buffer.concat([this.buffer, chunk]);
        let parsed = true;
        while (parsed) {
          const out = this.parse(0);
          if (!out) break;
          parsed = true;
          this.buffer = this.buffer.subarray(out.next);
          this.dispatch(out.value);
        }
      });
    });
  }

  // Minimal RESP2 parser. Returns null when more bytes are needed.
  parse(pos) {
    if (pos >= this.buffer.length) return null;
    const type = String.fromCharCode(this.buffer[pos]);
    const nl = this.buffer.indexOf('\r\n', pos);
    if (nl === -1) return null;
    const line = this.buffer.subarray(pos + 1, nl).toString();
    const after = nl + 2;
    if (type === '+' || type === '-' || type === ':') {
      return { value: type === ':' ? Number(line) : line, next: after };
    }
    if (type === '$') {
      const len = Number(line);
      if (len === -1) return { value: null, next: after };
      if (this.buffer.length < after + len + 2) return null;
      return { value: this.buffer.subarray(after, after + len).toString(), next: after + len + 2 };
    }
    if (type === '*') {
      const count = Number(line);
      if (count === -1) return { value: null, next: after };
      const items = [];
      let cursor = after;
      for (let i = 0; i < count; i += 1) {
        const out = this.parse(cursor);
        if (!out) return null;
        items.push(out.value);
        cursor = out.next;
      }
      return { value: items, next: cursor };
    }
    return { value: line, next: after };
  }

  dispatch(value) {
    // Pub/sub push frames: ["message", channel, payload]
    if (Array.isArray(value) && value[0] === 'message') {
      for (const h of this.handlers) h(String(value[2]));
      return;
    }
    const waiter = this.pending.shift();
    if (waiter) waiter(value);
  }

  send(args) {
    const payload = `*${args.length}\r\n${args
      .map((a) => `$${Buffer.byteLength(String(a))}\r\n${a}\r\n`)
      .join('')}`;
    if (!this.connected) return Promise.resolve(null);
    return new Promise((resolve) => {
      this.pending.push(resolve);
      this.socket.write(payload);
    });
  }

  async auth() {
    if (this.password) await this.send(['AUTH', this.password]);
  }

  close() {
    this.closing = true;
    this.socket?.end();
  }
}

/* ------------------------------------------------------------------- bus */

export function createBus({ redisUrl = '' } = {}) {
  const emitter = new EventEmitter();
  emitter.setMaxListeners(0);
  let pub;
  let sub;
  const name = redisUrl ? 'redis' : 'memory';

  async function init() {
    if (!redisUrl) return;
    pub = new RespClient(redisUrl);
    sub = new RespClient(redisUrl);
    await pub.connect();
    await sub.connect();
    await pub.auth();
    await sub.auth();
    sub.handlers.push((payload) => {
      try {
        emitter.emit('message', JSON.parse(payload));
      } catch {
        /* ignore malformed */
      }
    });
    await sub.send(['SUBSCRIBE', CHANNEL]);
  }

  return {
    name,
    init,
    /** Publish an event to every hub instance. */
    async publish(event) {
      if (name === 'memory') {
        emitter.emit('message', event);
        return;
      }
      await pub.send(['PUBLISH', CHANNEL, JSON.stringify(event)]);
    },
    /** Local delivery (used by the memory backend and for same-process echoes). */
    subscribe(handler) {
      emitter.on('message', handler);
      return () => emitter.off('message', handler);
    },
    close() {
      pub?.close();
      sub?.close();
    },
  };
}

export default createBus;
