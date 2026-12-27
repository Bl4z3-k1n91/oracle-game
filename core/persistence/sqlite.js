import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const databasePath = process.env.COMPETITION_DB_PATH || path.join(root, "data", "competition.sqlite");
fs.mkdirSync(path.dirname(databasePath), { recursive: true });

export const database = new DatabaseSync(databasePath);
database.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS game_rooms (
    pin TEXT PRIMARY KEY CHECK (length(pin) = 6),
    host_token TEXT NOT NULL UNIQUE,
    mission_seed TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'lobby' CHECK (status IN ('lobby', 'started')),
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    dataset_version TEXT,
    event_definition TEXT
  );
  CREATE TABLE IF NOT EXISTS game_players (
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    name TEXT NOT NULL,
    joined_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, name)
  );
  CREATE TABLE IF NOT EXISTS team_sessions (
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    PRIMARY KEY (room_pin, player_name),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS team_recovery_tokens (
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    expires_at INTEGER NOT NULL,
    used_at INTEGER,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS game_progress (
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    payload TEXT NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS game_stage_unlocks (
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    stage TEXT NOT NULL,
    player_name TEXT,
    unlocked_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, stage, player_name)
  );
  CREATE TABLE IF NOT EXISTS game_scores (
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    player_name TEXT NOT NULL,
    stage TEXT NOT NULL,
    score REAL,
    points REAL,
    max_points REAL,
    credits REAL,
    time_taken_seconds REAL,
    status TEXT,
    payload TEXT NOT NULL,
    submitted_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name, stage),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS game_scores_room_stage_idx ON game_scores(room_pin, stage, updated_at);
  CREATE TABLE IF NOT EXISTS game_activity_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    player_name TEXT,
    event_type TEXT NOT NULL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL
  );
  CREATE INDEX IF NOT EXISTS game_activity_room_idx ON game_activity_log(room_pin, created_at);
  CREATE TABLE IF NOT EXISTS competition_events (
    id TEXT PRIMARY KEY,
    version TEXT NOT NULL,
    definition TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL
  );
  CREATE TABLE IF NOT EXISTS competition_submissions (
    id TEXT PRIMARY KEY,
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    event_id TEXT NOT NULL,
    stage_id TEXT NOT NULL,
    artifact TEXT NOT NULL,
    content_sha256 TEXT NOT NULL,
    manifest_sha256 TEXT NOT NULL,
    status TEXT NOT NULL DEFAULT 'received',
    score REAL,
    payload TEXT NOT NULL DEFAULT '{}',
    attempt INTEGER NOT NULL DEFAULT 1,
    submitted_at INTEGER NOT NULL,
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS competition_resource_ledger (
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    event_id TEXT NOT NULL,
    stage_id TEXT NOT NULL,
    reservation_id TEXT NOT NULL,
    resource TEXT NOT NULL,
    amount INTEGER NOT NULL CHECK (amount >= 0),
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name, event_id, stage_id, reservation_id),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS competition_round_releases (
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    stage_id TEXT NOT NULL,
    closed_at INTEGER NOT NULL,
    published_at INTEGER,
    PRIMARY KEY (room_pin, stage_id)
  );
  CREATE INDEX IF NOT EXISTS competition_submissions_room_stage_idx ON competition_submissions(room_pin, event_id, stage_id, submitted_at);
  CREATE TABLE IF NOT EXISTS ragtron_r2_artifacts (
    id TEXT PRIMARY KEY,
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    player_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('check', 'final')),
    archive_path TEXT NOT NULL,
    archive_sha256 TEXT NOT NULL,
    archive_bytes INTEGER NOT NULL,
    manifest_sha256 TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'grading', 'graded', 'failed', 'blocked', 'retryable')),
    result TEXT NOT NULL DEFAULT '{}',
    lease_token TEXT,
    lease_expires_at INTEGER,
    attempt_count INTEGER NOT NULL DEFAULT 0,
    failure_classification TEXT,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS ragtron_r2_artifacts_queue_idx ON ragtron_r2_artifacts(status, created_at);
  CREATE TABLE IF NOT EXISTS ragtron_r2_rounds (
    room_pin TEXT PRIMARY KEY REFERENCES game_rooms(pin) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    closed_at INTEGER,
    published_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS ragtron_r2_hints (
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    player_name TEXT NOT NULL,
    bug_id TEXT NOT NULL,
    request_id TEXT NOT NULL UNIQUE,
    created_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name, bug_id),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE TABLE IF NOT EXISTS ragtron_r3_rounds (
    room_pin TEXT PRIMARY KEY REFERENCES game_rooms(pin) ON DELETE CASCADE,
    started_at INTEGER NOT NULL,
    closed_at INTEGER,
    ready_at INTEGER,
    published_at INTEGER
  );
  CREATE TABLE IF NOT EXISTS ragtron_r3_submissions (
    id TEXT PRIMARY KEY,
    room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
    player_name TEXT NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('practice', 'final')),
    artifact_path TEXT NOT NULL,
    artifact_sha256 TEXT NOT NULL,
    artifact_bytes INTEGER NOT NULL,
    config_json TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('queued', 'grading', 'graded', 'failed')),
    score REAL,
    payload TEXT NOT NULL DEFAULT '{}',
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
  CREATE INDEX IF NOT EXISTS ragtron_r3_submissions_queue_idx ON ragtron_r3_submissions(status, created_at);
  CREATE INDEX IF NOT EXISTS ragtron_r3_submissions_team_idx ON ragtron_r3_submissions(room_pin, player_name, kind, created_at);
  CREATE TABLE IF NOT EXISTS ragtron_r4_evidence_submissions (
    room_pin TEXT NOT NULL,
    player_name TEXT NOT NULL,
    archive_id TEXT NOT NULL,
    question TEXT NOT NULL,
    document TEXT NOT NULL,
    result TEXT NOT NULL,
    submitted_at INTEGER NOT NULL,
    PRIMARY KEY (room_pin, player_name),
    FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
  );
`);

const roomColumns = database.prepare("PRAGMA table_info(game_rooms)").all().map(column => column.name);
if (!roomColumns.includes("event_id")) {
  try { database.exec("ALTER TABLE game_rooms ADD COLUMN event_id TEXT NOT NULL DEFAULT ''"); } catch (error) { if (!String(error.message).includes("duplicate column name")) throw error; }
}
if (!roomColumns.includes("started_at")) {
  try { database.exec("ALTER TABLE game_rooms ADD COLUMN started_at INTEGER"); } catch (error) { if (!String(error.message).includes("duplicate column name")) throw error; }
}
if (!roomColumns.includes("closed_at")) {
  try { database.exec("ALTER TABLE game_rooms ADD COLUMN closed_at INTEGER"); } catch (error) { if (!String(error.message).includes("duplicate column name")) throw error; }
}
if (!roomColumns.includes("event_definition")) {
  try { database.exec("ALTER TABLE game_rooms ADD COLUMN event_definition TEXT"); } catch (error) { if (!String(error.message).includes("duplicate column name")) throw error; }
}
if (!roomColumns.includes("dataset_version")) {
  try { database.exec("ALTER TABLE game_rooms ADD COLUMN dataset_version TEXT"); } catch (error) { if (!String(error.message).includes("duplicate column name")) throw error; }
}

const r2ArtifactColumns = database.prepare("PRAGMA table_info(ragtron_r2_artifacts)").all().map(column => column.name);
for (const [name, definition] of [
  ["lease_token", "TEXT"],
  ["lease_expires_at", "INTEGER"],
  ["attempt_count", "INTEGER NOT NULL DEFAULT 0"],
  ["failure_classification", "TEXT"],
  ["last_heartbeat_at", "INTEGER"],
  ["next_retry_at", "INTEGER"],
  ["variant_id", "TEXT"],
  ["grader_version", "TEXT"],
  ["scorer_version", "TEXT"],
  ["sandbox_image_digest", "TEXT"],
  ["eval_config_version", "TEXT"],
  ["metrics", "TEXT"]
]) {
  if (!r2ArtifactColumns.includes(name)) database.exec(`ALTER TABLE ragtron_r2_artifacts ADD COLUMN ${name} ${definition}`);
}

const r2ArtifactDefinition = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'ragtron_r2_artifacts'").get()?.sql || "";
if (!/['"]blocked['"]/i.test(r2ArtifactDefinition)) {
  database.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE ragtron_r2_artifacts_migration (
      id TEXT PRIMARY KEY,
      room_pin TEXT NOT NULL REFERENCES game_rooms(pin) ON DELETE CASCADE,
      player_name TEXT NOT NULL,
      kind TEXT NOT NULL CHECK (kind IN ('check', 'final')),
      archive_path TEXT NOT NULL,
      archive_sha256 TEXT NOT NULL,
      archive_bytes INTEGER NOT NULL,
      manifest_sha256 TEXT NOT NULL,
      status TEXT NOT NULL CHECK (status IN ('queued', 'grading', 'graded', 'failed', 'blocked', 'retryable')),
      result TEXT NOT NULL DEFAULT '{}',
      lease_token TEXT,
      lease_expires_at INTEGER,
      attempt_count INTEGER NOT NULL DEFAULT 0,
      failure_classification TEXT,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      FOREIGN KEY (room_pin, player_name) REFERENCES game_players(room_pin, name) ON DELETE CASCADE
    );
    INSERT INTO ragtron_r2_artifacts_migration (id, room_pin, player_name, kind, archive_path, archive_sha256, archive_bytes, manifest_sha256, status, result, lease_token, lease_expires_at, attempt_count, failure_classification, created_at, updated_at)
      SELECT id, room_pin, player_name, kind, archive_path, archive_sha256, archive_bytes, manifest_sha256, status, result, lease_token, lease_expires_at, attempt_count, failure_classification, created_at, updated_at FROM ragtron_r2_artifacts;
    DROP TABLE ragtron_r2_artifacts;
    ALTER TABLE ragtron_r2_artifacts_migration RENAME TO ragtron_r2_artifacts;
    CREATE INDEX IF NOT EXISTS ragtron_r2_artifacts_queue_idx ON ragtron_r2_artifacts(status, created_at);
    PRAGMA foreign_keys = ON;
  `);
}

const scoreDefinition = database.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'game_scores'").get()?.sql || "";
if (/CHECK\s*\(stage/i.test(scoreDefinition)) {
  database.exec(`
    PRAGMA foreign_keys = OFF;
    CREATE TABLE game_scores_template (
      room_pin TEXT NOT NULL,
      player_name TEXT NOT NULL,
      stage TEXT NOT NULL,
      score REAL,
      points REAL,
      max_points REAL,
      credits REAL,
      time_taken_seconds REAL,
      status TEXT,
      payload TEXT NOT NULL,
      submitted_at INTEGER NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL,
      PRIMARY KEY (room_pin, player_name, stage),
      FOREIGN KEY (room_pin) REFERENCES game_rooms(pin) ON DELETE CASCADE
    );
    INSERT INTO game_scores_template SELECT * FROM game_scores;
    DROP TABLE game_scores;
    ALTER TABLE game_scores_template RENAME TO game_scores;
    CREATE INDEX IF NOT EXISTS game_scores_room_stage_idx ON game_scores(room_pin, stage, updated_at);
    PRAGMA foreign_keys = ON;
  `);
}

export function transaction(callback) {
  database.exec("BEGIN IMMEDIATE");
  try {
    const result = callback();
    database.exec("COMMIT");
    return result;
  } catch (error) {
    database.exec("ROLLBACK");
    throw error;
  }
}

export function logActivity(roomPin, playerName, eventType, payload = {}) {
  database.prepare("INSERT INTO game_activity_log (room_pin, player_name, event_type, payload, created_at) VALUES (?, ?, ?, ?, ?)").run(roomPin, playerName || null, eventType, JSON.stringify(payload), Date.now());
}

export { databasePath };
