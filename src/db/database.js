const path = require('path');
const Database = require('better-sqlite3');

const dbPath = path.join(process.cwd(), 'data.sqlite');
const db = new Database(dbPath);

db.pragma('journal_mode = WAL');

function tableExists(tableName) {
  const row = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?")
    .get(tableName);
  return Boolean(row);
}

function getColumns(tableName) {
  return db.prepare(`PRAGMA table_info(${tableName})`).all();
}

function ensureUsersTable() {
  const requiredColumns = [
    'phone_e164',
    'status',
    'step',
    'first_name',
    'last_name',
    'frequency_preference',
    'timezone',
    'preferred_morning_time',
    'consent_timestamp',
    'consent_ip',
    'subscribed',
    'created_at',
    'updated_at'
  ];

  if (tableExists('users')) {
    const existingColumns = getColumns('users').map((c) => c.name);
    const hasAllRequired = requiredColumns.every((column) => existingColumns.includes(column));

    if (!hasAllRequired) {
      const backupName = `users_legacy_${Date.now()}`;
      db.exec(`ALTER TABLE users RENAME TO ${backupName}`);
    }
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS users (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      phone_e164 TEXT NOT NULL UNIQUE,
      status TEXT NOT NULL DEFAULT 'active',
      step TEXT NOT NULL DEFAULT 'ASK_FIRST_NAME',
      first_name TEXT,
      last_name TEXT,
      frequency_preference INTEGER,
      timezone TEXT NOT NULL DEFAULT 'America/New_York',
      preferred_morning_time TEXT,
      consent_timestamp TEXT NOT NULL,
      consent_ip TEXT,
      subscribed INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

ensureUsersTable();

db.exec(`
CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  goal_text TEXT NOT NULL,
  plan_json TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS daily_schedules (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  schedule_date TEXT NOT NULL,
  delay_minutes INTEGER NOT NULL,
  morning_send_at_utc TEXT NOT NULL,
  midday_send_at_utc TEXT,
  evening_send_at_utc TEXT,
  morning_sent_at_utc TEXT,
  midday_sent_at_utc TEXT,
  evening_sent_at_utc TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(user_id, schedule_date),
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS inbound_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  from_phone TEXT NOT NULL,
  body TEXT NOT NULL,
  normalized_keyword TEXT,
  received_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);

CREATE TABLE IF NOT EXISTS outbound_messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL,
  to_phone TEXT NOT NULL,
  body TEXT NOT NULL,
  message_type TEXT NOT NULL,
  provider_sid TEXT,
  status TEXT NOT NULL,
  error_message TEXT,
  created_at TEXT NOT NULL,
  FOREIGN KEY (user_id) REFERENCES users(id)
);
`);

module.exports = db;
