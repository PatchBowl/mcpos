/**
 * Schema migrations, applied in order and tracked with SQLite's user_version.
 * Plain SQL in code rather than files on disk, so the compiled binary carries
 * them. Never edit a released migration: add a new one.
 */
export const MIGRATIONS: readonly string[] = [
  `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value BLOB NOT NULL
  );
  CREATE TABLE secrets (
    server_id TEXT NOT NULL,
    key TEXT NOT NULL,
    ciphertext BLOB NOT NULL,
    iv BLOB NOT NULL,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    rotated_at TEXT,
    PRIMARY KEY (server_id, key)
  );
  CREATE TABLE settings (
    server_id TEXT NOT NULL,
    key TEXT NOT NULL,
    value TEXT NOT NULL,
    updated_at TEXT NOT NULL,
    PRIMARY KEY (server_id, key)
  );
  CREATE TABLE runs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    server_id TEXT NOT NULL,
    status TEXT NOT NULL CHECK (status IN ('starting', 'running', 'exited', 'failed')),
    pid INTEGER,
    command TEXT NOT NULL,
    started_at TEXT NOT NULL,
    ended_at TEXT,
    exit_code INTEGER,
    signal TEXT,
    error TEXT
  );
  CREATE INDEX runs_server ON runs (server_id, id);
  CREATE TABLE run_logs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    run_id INTEGER NOT NULL REFERENCES runs (id) ON DELETE CASCADE,
    server_id TEXT NOT NULL,
    at TEXT NOT NULL,
    stream TEXT NOT NULL CHECK (stream IN ('stderr', 'event')),
    line TEXT NOT NULL
  );
  CREATE INDEX run_logs_server ON run_logs (server_id, id);
  CREATE INDEX run_logs_run ON run_logs (run_id, id);
  `,
  `
  CREATE TABLE installed (
    server_id TEXT PRIMARY KEY,
    installed_at TEXT NOT NULL
  );
  CREATE TABLE clients (
    client_id TEXT PRIMARY KEY,
    enabled INTEGER NOT NULL,
    config_path TEXT,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE client_backups (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    client_id TEXT NOT NULL,
    config_path TEXT NOT NULL,
    backup_file TEXT,
    existed INTEGER NOT NULL,
    reason TEXT NOT NULL CHECK (reason IN ('sync', 'restore')),
    batch TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX client_backups_client ON client_backups (client_id, id);
  CREATE INDEX client_backups_batch ON client_backups (batch);
  `,
  `
  ALTER TABLE runs ADD COLUMN host TEXT;
  `,
];
