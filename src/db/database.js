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

function foreignKeyReferencesUsersLegacy(tableName) {
  if (!tableExists(tableName)) return false;
  const fks = db.prepare(`PRAGMA foreign_key_list(${tableName})`).all();
  return fks.some((fk) => fk.from === 'user_id' && fk.table !== 'users');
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
      onboarding_goals_draft TEXT,
      consent_timestamp TEXT NOT NULL,
      consent_ip TEXT,
      subscribed INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
  `);
}

ensureUsersTable();

function ensureUsersOptionalColumns() {
  const columns = getColumns('users').map((c) => c.name);
  if (!columns.includes('onboarding_goals_draft')) {
    db.exec('ALTER TABLE users ADD COLUMN onboarding_goals_draft TEXT');
  }
}

ensureUsersOptionalColumns();

function createGoalsTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS goals (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER NOT NULL,
      goal_text TEXT NOT NULL,
      plan_json TEXT NOT NULL,
      created_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);
}

function createDailySchedulesTable() {
  db.exec(`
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
  `);
}

function createInboundMessagesTable() {
  db.exec(`
    CREATE TABLE IF NOT EXISTS inbound_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      user_id INTEGER,
      from_phone TEXT NOT NULL,
      body TEXT NOT NULL,
      normalized_keyword TEXT,
      received_at TEXT NOT NULL,
      FOREIGN KEY (user_id) REFERENCES users(id)
    );
  `);
}

function createOutboundMessagesTable() {
  db.exec(`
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
}

createGoalsTable();
createDailySchedulesTable();
createInboundMessagesTable();
createOutboundMessagesTable();

function repairLegacyForeignKeys() {
  const needsRepair = ['goals', 'daily_schedules', 'inbound_messages', 'outbound_messages'].some((table) =>
    foreignKeyReferencesUsersLegacy(table)
  );
  if (!needsRepair) return;

  const now = Date.now();
  db.exec('PRAGMA foreign_keys = OFF');
  const tx = db.transaction(() => {
    if (foreignKeyReferencesUsersLegacy('goals')) {
      const oldTable = `goals_legacy_${now}`;
      db.exec(`ALTER TABLE goals RENAME TO ${oldTable}`);
      createGoalsTable();
      db.exec(`
        INSERT INTO goals (id, user_id, goal_text, plan_json, created_at)
        SELECT g.id, g.user_id, g.goal_text, g.plan_json, g.created_at
        FROM ${oldTable} g
        INNER JOIN users u ON u.id = g.user_id
      `);
    }

    if (foreignKeyReferencesUsersLegacy('daily_schedules')) {
      const oldTable = `daily_schedules_legacy_${now}`;
      db.exec(`ALTER TABLE daily_schedules RENAME TO ${oldTable}`);
      createDailySchedulesTable();
      db.exec(`
        INSERT INTO daily_schedules (
          id, user_id, schedule_date, delay_minutes, morning_send_at_utc, midday_send_at_utc, evening_send_at_utc,
          morning_sent_at_utc, midday_sent_at_utc, evening_sent_at_utc, created_at
        )
        SELECT
          d.id, d.user_id, d.schedule_date, d.delay_minutes, d.morning_send_at_utc, d.midday_send_at_utc, d.evening_send_at_utc,
          d.morning_sent_at_utc, d.midday_sent_at_utc, d.evening_sent_at_utc, d.created_at
        FROM ${oldTable} d
        INNER JOIN users u ON u.id = d.user_id
      `);
    }

    if (foreignKeyReferencesUsersLegacy('inbound_messages')) {
      const oldTable = `inbound_messages_legacy_${now}`;
      db.exec(`ALTER TABLE inbound_messages RENAME TO ${oldTable}`);
      createInboundMessagesTable();
      db.exec(`
        INSERT INTO inbound_messages (id, user_id, from_phone, body, normalized_keyword, received_at)
        SELECT
          i.id,
          CASE WHEN u.id IS NULL THEN NULL ELSE i.user_id END,
          i.from_phone,
          i.body,
          i.normalized_keyword,
          i.received_at
        FROM ${oldTable} i
        LEFT JOIN users u ON u.id = i.user_id
      `);
    }

    if (foreignKeyReferencesUsersLegacy('outbound_messages')) {
      const oldTable = `outbound_messages_legacy_${now}`;
      db.exec(`ALTER TABLE outbound_messages RENAME TO ${oldTable}`);
      createOutboundMessagesTable();
      db.exec(`
        INSERT INTO outbound_messages (id, user_id, to_phone, body, message_type, provider_sid, status, error_message, created_at)
        SELECT o.id, o.user_id, o.to_phone, o.body, o.message_type, o.provider_sid, o.status, o.error_message, o.created_at
        FROM ${oldTable} o
        INNER JOIN users u ON u.id = o.user_id
      `);
    }
  });

  tx();
  db.exec('PRAGMA foreign_keys = ON');
}

repairLegacyForeignKeys();

module.exports = db;
