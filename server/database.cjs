'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { DatabaseSync } = require('node:sqlite');

const DEFAULT_DATABASE_PATH = path.join(__dirname, '..', 'data', 'sintonia.sqlite');
const MIGRATIONS = [
  `CREATE TABLE channels (
     id TEXT PRIMARY KEY,
     number INTEGER NOT NULL UNIQUE CHECK (number > 0),
     name TEXT NOT NULL CHECK (length(trim(name)) > 0),
     description TEXT NOT NULL DEFAULT '',
     category TEXT NOT NULL DEFAULT 'Geral',
     mark TEXT NOT NULL DEFAULT 'play_arrow',
     color TEXT NOT NULL DEFAULT '#7c5cff',
     created_at TEXT NOT NULL
   );
   CREATE TABLE videos (
     id TEXT PRIMARY KEY,
     title TEXT NOT NULL,
     author TEXT NOT NULL DEFAULT '',
     description TEXT NOT NULL DEFAULT '',
     duration_seconds INTEGER NOT NULL CHECK (duration_seconds > 0),
     checked_at TEXT NOT NULL
   );
   CREATE TABLE schedules (
     id TEXT PRIMARY KEY,
     channel_id TEXT NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
     date TEXT NOT NULL,
     base_duration_seconds INTEGER NOT NULL CHECK (base_duration_seconds BETWEEN 85800 AND 87000),
     created_at TEXT NOT NULL,
     UNIQUE (channel_id, date)
   );
   CREATE TABLE schedule_items (
     schedule_id TEXT NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
     position INTEGER NOT NULL CHECK (position >= 0),
     video_id TEXT NOT NULL REFERENCES videos(id) ON DELETE RESTRICT,
     title TEXT NOT NULL,
     author TEXT NOT NULL DEFAULT '',
     description TEXT NOT NULL DEFAULT '',
     source_duration_seconds INTEGER NOT NULL CHECK (source_duration_seconds > 0),
     start_second INTEGER NOT NULL CHECK (start_second >= 0 AND start_second < 86400),
     end_second INTEGER NOT NULL CHECK (end_second > start_second AND end_second <= 86400),
     is_repeat INTEGER NOT NULL DEFAULT 0 CHECK (is_repeat IN (0, 1)),
     PRIMARY KEY (schedule_id, position)
   );
   CREATE INDEX schedules_channel_date_idx ON schedules(channel_id, date DESC);
   CREATE UNIQUE INDEX schedule_items_position_idx ON schedule_items(schedule_id, position);`,
  `ALTER TABLE schedules ADD COLUMN is_demo INTEGER NOT NULL DEFAULT 0 CHECK (is_demo IN (0, 1));`
];

function createDatabase(options = {}) {
  const filename = options.filename || options.path || DEFAULT_DATABASE_PATH;
  if (filename !== ':memory:') fs.mkdirSync(path.dirname(path.resolve(filename)), { recursive: true });
  const db = new DatabaseSync(filename);
  db.exec('PRAGMA foreign_keys = ON;');
  if (filename !== ':memory:') db.exec('PRAGMA journal_mode = WAL;');
  migrate(db);
  return db;
}

function migrate(db) {
  const current = db.prepare('PRAGMA user_version').get().user_version;
  if (current > MIGRATIONS.length) throw new Error(`Versão de banco não suportada: ${current}`);
  for (let version = current; version < MIGRATIONS.length; version += 1) {
    db.exec('BEGIN IMMEDIATE');
    try {
      db.exec(MIGRATIONS[version]);
      db.exec(`PRAGMA user_version = ${version + 1}`);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
}

module.exports = { createDatabase, migrate, DEFAULT_DATABASE_PATH };
