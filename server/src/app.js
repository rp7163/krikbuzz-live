import express from 'express';
import cors from 'cors';
import authRoutes from './routes/auth.js';
import { createApiRouter } from './routes/api.js';

export function createApp({ hub, simulator }) {
  const app = express();
  app.set('trust proxy', true);
  app.use(cors({ origin: true, credentials: false }));
  app.use(express.json({ limit: '32kb' }));

  // API responses are live data: never let a browser or proxy serve them stale.
  app.use('/api', (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  });

  // Contract: exactly { "status": "ok" }
  app.get('/api/health', (_req, res) => res.json({ status: 'ok' }));

  app.use('/api/auth', authRoutes);
  app.use('/api', createApiRouter({ hub, simulator }));

  // 404 for unknown API routes (never falls through to the SPA HTML)
  app.use('/api', (req, res) =>
    res.status(404).json({ error: 'not_found', message: `No route for ${req.method} ${req.originalUrl}` })
  );

  // Centralised error handler: JSON always, never a stack trace to clients.
  app.use((err, _req, res, _next) => {
    console.error('[api] unhandled', err);
    if (res.headersSent) return;
    res.status(err.status || 500).json({ error: 'server_error', message: 'Something went wrong' });
  });

  return app;
}

export default createApp;
