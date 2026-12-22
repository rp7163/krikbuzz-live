/**
 * A tiny Redis-compatible pub/sub server for local demos and CI.
 * It speaks enough RESP2 (PING, AUTH, SUBSCRIBE, UNSUBSCRIBE, PUBLISH, COMMAND,
 * QUIT) for Krikbuzz's fan-out bus, so you can prove the 2-instance story
 * without installing Redis. Production uses a real Redis (REDIS_URL).
 *
 *   node scripts/dev-redis.js [port]
 */
import net from 'node:net';

const PORT = Number(process.argv[2] || process.env.REDIS_PORT || 6390);
const subscribers = new Map(); // channel -> Set<socket>

function encode(value) {
  if (Array.isArray(value)) {
    return `*${value.length}\r\n${value.map(encode).join('')}`;
  }
  if (value === null || value === undefined) return '$-1\r\n';
  if (typeof value === 'number') return `:${value}\r\n`;
  return `$${Buffer.byteLength(String(value))}\r\n${value}\r\n`;
}

function parse(buffer) {
  const commands = [];
  let offset = 0;
  while (offset < buffer.length) {
    if (buffer[offset] !== 0x2a) break; // '*'
    const end = buffer.indexOf('\r\n', offset);
    if (end === -1) break;
    const count = Number(buffer.subarray(offset + 1, end).toString());
    let cursor = end + 2;
    const args = [];
    let complete = true;
    for (let i = 0; i < count; i += 1) {
      if (buffer[cursor] !== 0x24) {
        complete = false;
        break;
      }
      const lenEnd = buffer.indexOf('\r\n', cursor);
      if (lenEnd === -1) {
        complete = false;
        break;
      }
      const len = Number(buffer.subarray(cursor + 1, lenEnd).toString());
      const start = lenEnd + 2;
      if (buffer.length < start + len + 2) {
        complete = false;
        break;
      }
      args.push(buffer.subarray(start, start + len).toString());
      cursor = start + len + 2;
    }
    if (!complete) break;
    commands.push(args);
    offset = cursor;
  }
  return { commands, rest: buffer.subarray(offset) };
}

const server = net.createServer((socket) => {
  let buffered = Buffer.alloc(0);
  socket.subscriptions = new Set();

  socket.on('data', (chunk) => {
    buffered = Buffer.concat([buffered, chunk]);
    const { commands, rest } = parse(buffered);
    buffered = rest;

    for (const [raw, ...args] of commands) {
      const cmd = String(raw).toUpperCase();
      switch (cmd) {
        case 'PING':
          socket.write(encode('PONG'));
          break;
        case 'AUTH':
        case 'SELECT':
        case 'CLIENT':
          socket.write(encode('OK'));
          break;
        case 'COMMAND':
          socket.write(encode([]));
          break;
        case 'QUIT':
          socket.end(encode('OK'));
          break;
        case 'SUBSCRIBE': {
          const channel = args[0];
          socket.subscriptions.add(channel);
          if (!subscribers.has(channel)) subscribers.set(channel, new Set());
          subscribers.get(channel).add(socket);
          socket.write(encode(['subscribe', channel, socket.subscriptions.size]));
          break;
        }
        case 'UNSUBSCRIBE': {
          for (const channel of socket.subscriptions) {
            subscribers.get(channel)?.delete(socket);
            socket.write(encode(['unsubscribe', channel, 0]));
          }
          socket.subscriptions.clear();
          break;
        }
        case 'PUBLISH': {
          const [channel, payload] = args;
          const set = subscribers.get(channel) || new Set();
          for (const sub of set) {
            try {
              sub.write(encode(['message', channel, payload]));
            } catch {
              set.delete(sub);
            }
          }
          socket.write(encode(set.size));
          break;
        }
        default:
          socket.write(encode(`ERR unknown command '${cmd}'`));
      }
    }
  });

  socket.on('close', () => {
    for (const channel of socket.subscriptions) subscribers.get(channel)?.delete(socket);
  });
  socket.on('error', () => {});
});

server.listen(PORT, '0.0.0.0', () => console.log(`[dev-redis] listening on ${PORT} (pub/sub only)`));
