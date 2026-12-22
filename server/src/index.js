import http from 'node:http';
import path from 'node:path';
import fs from 'node:fs';
import express from 'express';
import config from './config.js';
import { getDb } from './db.js';
import { createApp } from './app.js';
import { createHub } from './ws/hub.js';
import { createBus } from './ws/pubsub.js';
import { createSimulator } from './services/simulator.js';
import { seedAdmin } from './seed.js';

async function main() {
  getDb(); // run migrations before anything serves traffic

  const bus = createBus({ redisUrl: config.redisUrl });
  await bus.init();

  const server = http.createServer();
  const hub = createHub({ server, bus });
  hub.busName = bus.name;

  const simulator = createSimulator({ hub });
  simulator.setupMatch();

  const app = createApp({ hub, simulator });

  // Serve the built client when it exists (single-service deploy).
  const clientDist = path.join(config.root, 'client', 'dist');
  if (fs.existsSync(clientDist)) {
    app.use(express.static(clientDist, { index: false, maxAge: '1h' }));
    app.get(/^\/(?!api|ws).*/, (_req, res) => res.sendFile(path.join(clientDist, 'index.html')));
  } else {
    app.get('/', (_req, res) =>
      res.type('text/plain').send('Krikbuzz Live API is running. Build the client (npm run build) for the UI.')
    );
  }

  server.on('request', app);

  seedAdmin();

  server.listen(config.port, config.host, () => {
    console.log(`[krikbuzz] http://${config.host}:${config.port}  bus=${bus.name}  ws=/ws`);
  });

  if (config.simEnabled) simulator.start();

  const shutdown = () => {
    console.log('[krikbuzz] shutting down');
    simulator.stop();
    hub.close();
    bus.close();
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(0), 3000).unref();
  };
  process.on('SIGTERM', shutdown);
  process.on('SIGINT', shutdown);

  return { server, hub, simulator, bus };
}

main().catch((err) => {
  console.error('[krikbuzz] fatal', err);
  process.exit(1);
});
