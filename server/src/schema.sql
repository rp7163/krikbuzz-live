-- Krikbuzz Live schema (SQLite). Designed so a Postgres port only needs
-- type changes: every row is flat, every write is transactional.
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name          TEXT NOT NULL,
  role          TEXT NOT NULL DEFAULT 'fan' CHECK (role IN ('fan','admin')),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS matches (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  team_a     TEXT NOT NULL,
  team_b     TEXT NOT NULL,
  venue      TEXT,
  format     TEXT NOT NULL DEFAULT 'T20',
  status     TEXT NOT NULL DEFAULT 'live',
  instance   INTEGER NOT NULL DEFAULT 1, -- bumped when the demo loop restarts
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS innings (
  id           INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id     TEXT NOT NULL,
  instance     INTEGER NOT NULL,
  innings_no   INTEGER NOT NULL,
  batting_team TEXT NOT NULL,
  bowling_team TEXT NOT NULL,
  runs         INTEGER NOT NULL DEFAULT 0,
  wickets      INTEGER NOT NULL DEFAULT 0,
  legal_balls  INTEGER NOT NULL DEFAULT 0,
  extras       INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL DEFAULT 'live',
  summary      TEXT,
  highlights   TEXT, -- JSON array of 3 strings (G2)
  started_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  ended_at     TEXT,
  UNIQUE (match_id, instance, innings_no)
);

-- One row per delivery. `seq` is global-monotonic: the replay cursor.
CREATE TABLE IF NOT EXISTS balls (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id        TEXT NOT NULL,
  instance        INTEGER NOT NULL,
  innings         INTEGER NOT NULL,
  over_no         INTEGER NOT NULL, -- 1-based over of the innings
  delivery_no     INTEGER NOT NULL, -- nth delivery of the over, extras included
  ball_no         INTEGER NOT NULL, -- nth LEGAL ball of the over (1..6)
  runs_bat        INTEGER NOT NULL DEFAULT 0,
  extras          INTEGER NOT NULL DEFAULT 0,
  extra_type      TEXT,
  is_legal        INTEGER NOT NULL DEFAULT 1,
  wicket          INTEGER NOT NULL DEFAULT 0,
  wicket_type     TEXT,
  batter          TEXT NOT NULL,
  bowler          TEXT NOT NULL,
  runs_total      INTEGER NOT NULL DEFAULT 0,
  score_runs      INTEGER NOT NULL DEFAULT 0,
  score_wickets   INTEGER NOT NULL DEFAULT 0,
  score_legal_balls INTEGER NOT NULL DEFAULT 0,
  commentary      TEXT,
  commentary_source TEXT,
  created_at      TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_balls_match_seq ON balls (match_id, seq);
CREATE INDEX IF NOT EXISTS idx_balls_instance ON balls (match_id, instance, innings, over_no);

CREATE TABLE IF NOT EXISTS predictions (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id   TEXT NOT NULL,
  instance   INTEGER NOT NULL,
  innings    INTEGER NOT NULL,
  over_no    INTEGER NOT NULL,
  user_id    TEXT NOT NULL,
  bucket     TEXT NOT NULL CHECK (bucket IN ('0-5','6-10','11+')),
  points     INTEGER,         -- NULL until the over is scored
  created_at TEXT NOT NULL,
  UNIQUE (match_id, instance, innings, over_no, user_id) -- one per fan per over
);

CREATE TABLE IF NOT EXISTS chat_messages (
  id         INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id   TEXT NOT NULL,
  user_id    TEXT,
  name       TEXT NOT NULL,
  text       TEXT NOT NULL,
  blocked    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_chat_match ON chat_messages (match_id, id);
CREATE INDEX IF NOT EXISTS idx_chat_user_time ON chat_messages (match_id, user_id, created_at);

CREATE TABLE IF NOT EXISTS over_results (
  id       INTEGER PRIMARY KEY AUTOINCREMENT,
  match_id TEXT NOT NULL,
  instance INTEGER NOT NULL,
  innings  INTEGER NOT NULL,
  over_no  INTEGER NOT NULL,
  runs     INTEGER NOT NULL,
  bucket   TEXT NOT NULL,
  UNIQUE (match_id, instance, innings, over_no)
);
