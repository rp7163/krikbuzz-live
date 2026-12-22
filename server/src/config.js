// Central configuration. Everything is env-overridable so one image can run
// locally, in CI and on Render without code changes.
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(__dirname, '../..');

const num = (v, d) => (v === undefined || v === '' || Number.isNaN(Number(v)) ? d : Number(v));

export const config = {
  port: num(process.env.PORT, 8080),
  host: process.env.HOST || '0.0.0.0',
  root,
  dbPath: process.env.DB_PATH || path.join(root, 'data', 'krikbuzz.sqlite'),
  jwtSecret: process.env.JWT_SECRET || 'dev-only-secret-change-me',
  jwtTtl: process.env.JWT_TTL || '7d',
  adminEmails: (process.env.ADMIN_EMAILS || 'admin@krikbuzz.test')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean),

  demoMatchId: 'demo',
  // Simulator: a ball at least every 3s (contract). 1.6-2.4s keeps the feed lively.
  simMinMs: num(process.env.SIM_MIN_MS, 1600),
  simMaxMs: num(process.env.SIM_MAX_MS, 2400),
  simEnabled: process.env.SIM_ENABLED !== 'false',

  // Realtime
  chatRateLimit: { messages: 5, windowMs: 10_000 },

  // LLM (all optional -> deterministic grounded fallback kicks in)
  llm: {
    provider: (process.env.LLM_PROVIDER || 'auto').toLowerCase(), // auto|gemini|groq|openrouter|none
    geminiKey: process.env.GEMINI_API_KEY || '',
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.0-flash',
    groqKey: process.env.GROQ_API_KEY || '',
    groqModel: process.env.GROQ_MODEL || 'llama-3.3-70b-versatile',
    openrouterKey: process.env.OPENROUTER_API_KEY || '',
    openrouterModel: process.env.OPENROUTER_MODEL || 'google/gemma-2-9b-it:free',
    timeoutMs: num(process.env.LLM_TIMEOUT_MS, 2500),
    moderateTimeoutMs: num(process.env.LLM_MODERATE_TIMEOUT_MS, 1200),
  },

  // Redis pub/sub for scale-out (G1). Empty -> single-process broadcast.
  redisUrl: process.env.REDIS_URL || '',
  // Postgres LISTEN/NOTIFY is an alternative bus when a Postgres URL is set.
  databaseUrl: process.env.DATABASE_URL || '',
};

export default config;
