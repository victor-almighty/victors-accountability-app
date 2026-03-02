const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const db = require('../db/database');
const { sendSms } = require('../services/twilioService');

dayjs.extend(utc);
dayjs.extend(timezone);

const STOP_KEYWORDS = new Set(['STOP', 'CANCEL', 'UNSUBSCRIBE', 'END', 'QUIT']);

function randomDelayMinutes() {
  return Math.floor(Math.random() * 46);
}

function getFrequencyTimes(dateStr, tz, frequencyPreference) {
  const midday = dayjs.tz(`${dateStr} 13:00`, 'YYYY-MM-DD HH:mm', tz).utc().toISOString();
  const evening = dayjs.tz(`${dateStr} 20:00`, 'YYYY-MM-DD HH:mm', tz).utc().toISOString();

  if (frequencyPreference === 1) {
    return { middayUtc: null, eveningUtc: null };
  }

  if (frequencyPreference === 2) {
    return { middayUtc: null, eveningUtc: evening };
  }

  return { middayUtc: midday, eveningUtc: evening };
}

function buildDailySchedule(user, dateStr) {
  const tz = user.timezone || process.env.DEFAULT_TIMEZONE || 'America/New_York';
  const delay = randomDelayMinutes();
  const morning = dayjs
    .tz(`${dateStr} ${user.preferred_morning_time}`, 'YYYY-MM-DD HH:mm', tz)
    .add(delay, 'minute');

  const { middayUtc, eveningUtc } = getFrequencyTimes(dateStr, tz, user.frequency_preference || 3);

  return {
    delay,
    morningUtc: morning.utc().toISOString(),
    middayUtc,
    eveningUtc
  };
}

function ensureSchedulesForDate(dateStr) {
  const users = db
    .prepare(
      `SELECT id, timezone, preferred_morning_time, frequency_preference
       FROM users
       WHERE subscribed = 1
         AND status = 'active'
         AND step = 'ACTIVE'
         AND preferred_morning_time IS NOT NULL
         AND frequency_preference IN (1, 2, 3)`
    )
    .all();

  const existingStmt = db.prepare('SELECT id FROM daily_schedules WHERE user_id = ? AND schedule_date = ?');
  const insertStmt = db.prepare(`
    INSERT INTO daily_schedules (
      user_id, schedule_date, delay_minutes,
      morning_send_at_utc, midday_send_at_utc, evening_send_at_utc,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);

  const now = dayjs.utc().toISOString();

  for (const user of users) {
    const exists = existingStmt.get(user.id, dateStr);
    if (exists) continue;

    const schedule = buildDailySchedule(user, dateStr);
    insertStmt.run(
      user.id,
      dateStr,
      schedule.delay,
      schedule.morningUtc,
      schedule.middayUtc,
      schedule.eveningUtc,
      now
    );
  }
}

async function sendScheduledMessage(schedule, type, sentAtField) {
  const user = db.prepare('SELECT id, first_name, phone_e164, subscribed FROM users WHERE id = ?').get(schedule.user_id);
  if (!user || user.subscribed !== 1) return;

  let body;
  if (type === 'morning') {
    body = `Good morning, ${user.first_name || 'friend'} ☀️ What 3 things do you want to achieve today?`;
  } else if (type === 'midday') {
    body = `Midday check-in: How is your day going so far? Reply with a quick update.`;
  } else {
    body = `Evening recap: What did you get done today, and what is first tomorrow?`;
  }

  const result = await sendSms(user.phone_e164, body);

  db.prepare(`UPDATE daily_schedules SET ${sentAtField} = ? WHERE id = ?`).run(dayjs.utc().toISOString(), schedule.id);

  if (type === 'morning') {
    db.prepare("UPDATE users SET step = 'AWAITING_DAILY_GOALS', updated_at = ? WHERE id = ?").run(
      dayjs.utc().toISOString(),
      user.id
    );
  }

  db.prepare(`
    INSERT INTO outbound_messages (user_id, to_phone, body, message_type, provider_sid, status, error_message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    user.id,
    user.phone_e164,
    body,
    type,
    result.sid,
    result.status,
    result.error,
    dayjs.utc().toISOString()
  );
}

async function processDueMessages() {
  const nowIso = dayjs.utc().toISOString();

  const morningDue = db
    .prepare(
      `SELECT id, user_id
       FROM daily_schedules
       WHERE morning_sent_at_utc IS NULL
         AND morning_send_at_utc <= ?`
    )
    .all(nowIso);

  const middayDue = db
    .prepare(
      `SELECT id, user_id
       FROM daily_schedules
       WHERE midday_send_at_utc IS NOT NULL
         AND midday_sent_at_utc IS NULL
         AND midday_send_at_utc <= ?`
    )
    .all(nowIso);

  const eveningDue = db
    .prepare(
      `SELECT id, user_id
       FROM daily_schedules
       WHERE evening_send_at_utc IS NOT NULL
         AND evening_sent_at_utc IS NULL
         AND evening_send_at_utc <= ?`
    )
    .all(nowIso);

  for (const item of morningDue) {
    await sendScheduledMessage(item, 'morning', 'morning_sent_at_utc');
  }

  for (const item of middayDue) {
    await sendScheduledMessage(item, 'midday', 'midday_sent_at_utc');
  }

  for (const item of eveningDue) {
    await sendScheduledMessage(item, 'evening', 'evening_sent_at_utc');
  }
}

function normalizeKeyword(body) {
  return (body || '').trim().toUpperCase();
}

function isStopKeyword(body) {
  return STOP_KEYWORDS.has(normalizeKeyword(body));
}

module.exports = {
  ensureSchedulesForDate,
  processDueMessages,
  normalizeKeyword,
  isStopKeyword
};
