import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import Database from 'better-sqlite3';
import config from './config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

let db;

/** Synchronous sleep — only used while retrying a busy database at boot. */
const sleepSync = (ms) => {
  const shared = new SharedArrayBuffer(4);
  Atomics.wait(new Int32Array(shared), 0, 0, ms);
};

function openDatabase(file) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const conn = new Database(file);
  // Wait for the write lock instead of throwing: two hub instances share one file
  // during the scale-out demo, and balls must never fail to land.
  conn.pragma('busy_timeout = 10000');
  const schema = fs.readFileSync(path.join(__dirname, 'schema.sql'), 'utf8');
  for (let attempt = 0; attempt < 40; attempt += 1) {
    try {
      conn.pragma('journal_mode = WAL');
      conn.exec(schema);
      return conn;
    } catch (err) {
      const busy = String(err.code || '').includes('BUSY') || String(err.message || '').includes('BUSY');
      if (!busy) throw err;
      sleepSync(150);
    }
  }
  throw new Error('SQLite stayed busy for 6s while initialising the schema');
}

export function getDb() {
  if (db) return db;
  db = openDatabase(config.dbPath);
  return db;
}

/** Wrap a function in a single SQLite transaction (atomic ball + scorecard write). */
export function tx(fn) {
  return getDb().transaction(fn);
}

export function closeDb() {
  if (db) {
    db.close();
    db = undefined;
  }
}

export default getDb;
