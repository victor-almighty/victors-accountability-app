require('dotenv').config();

const path = require('path');
const express = require('express');
const dayjs = require('dayjs');
const utc = require('dayjs/plugin/utc');
const timezone = require('dayjs/plugin/timezone');
const twilio = require('twilio');

const db = require('./db/database');
const { sendSms } = require('./services/twilioService');
const { generateSimpleStepsForGoals } = require('./services/openaiService');
const { ensureSchedulesForDate, processDueMessages, normalizeKeyword, isStopKeyword } = require('./jobs/scheduler');

dayjs.extend(utc);
dayjs.extend(timezone);

const app = express();
const port = Number(process.env.PORT || 3000);
const contactEmail = process.env.CONTACT_EMAIL || 'support@victorsaccountabilityapp.com';
const appName = "Victor's Accountability App";

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.use(express.static(path.join(process.cwd(), 'public')));

app.get('/privacy', (_req, res) => {
  res.sendFile(path.join(process.cwd(), 'public', 'privacy.html'));
});

app.get('/terms', (_req, res) => {
  res.sendFile(path.join(process.cwd(), 'public', 'terms.html'));
});

function normalizePhone(phone) {
  const digits = String(phone || '').replace(/\D/g, '');

  if (digits.length < 10) return null;
  if (digits.length > 11) return null;
  if (digits.length === 11 && !digits.startsWith('1')) return null;

  const normalizedTen = digits.length === 10 ? digits : digits.slice(1);
  return `+1${normalizedTen}`;
}

function getRequestIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) {
    return fwd.split(',')[0].trim();
  }
  return req.socket?.remoteAddress || null;
}

function parseFrequency(value) {
  const trimmed = (value || '').trim();
  if (trimmed === '1' || trimmed === '2' || trimmed === '3') return Number(trimmed);
  return null;
}

function parseMorningTimeToHHMM(input) {
  const value = (input || '').trim().toLowerCase();
  if (!value) return null;

  const twentyFour = value.match(/^([01]?\d|2[0-3]):([0-5]\d)$/);
  if (twentyFour) {
    const hours = twentyFour[1].padStart(2, '0');
    return `${hours}:${twentyFour[2]}`;
  }

  const twelve = value.match(/^(1[0-2]|0?[1-9])(?::([0-5]\d))?\s*(am|pm)$/);
  if (!twelve) return null;

  let hour = Number(twelve[1]);
  const minute = (twelve[2] || '00').padStart(2, '0');
  const meridiem = twelve[3];

  if (meridiem === 'am') {
    if (hour === 12) hour = 0;
  } else if (hour !== 12) {
    hour += 12;
  }

  return `${String(hour).padStart(2, '0')}:${minute}`;
}

function extractThreeGoals(text) {
  const clean = (text || '').trim();
  if (!clean) return [];

  const normalized = clean
    .replace(/\r/g, '\n')
    .replace(/[0-9]+[\).:-]\s*/g, '\n')
    .replace(/\n+/g, '\n');

  let parts = normalized
    .split(/\n|,|;/)
    .map((item) => item.trim())
    .filter(Boolean);

  if (parts.length < 3 && clean.toLowerCase().includes(' and ')) {
    parts = clean
      .split(/\band\b/i)
      .map((item) => item.trim())
      .filter(Boolean);
  }

  return parts.slice(0, 3);
}

async function sendAndLog(userId, toPhone, body, messageType) {
  const result = await sendSms(toPhone, body);

  try {
    db.prepare(`
      INSERT INTO outbound_messages (user_id, to_phone, body, message_type, provider_sid, status, error_message, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `).run(userId, toPhone, body, messageType, result.sid, result.status, result.error, dayjs.utc().toISOString());
  } catch (error) {
    console.error('DB insert failed: outbound_messages', {
      userId,
      messageType,
      toPhone,
      error: error.message
    });
    throw error;
  }

  return result;
}

app.post('/api/signup', async (req, res) => {
  try {
    const phone = normalizePhone(req.body.phone);
    const consent = req.body.consent === true || req.body.consent === 'true' || req.body.consent === 'on';

    if (!phone) {
      return res.status(400).json({
        error: 'Phone number must be a valid US number (10 digits, or 11 digits starting with 1).'
      });
    }

    if (!consent) {
      return res.status(400).json({ error: 'SMS consent is required.' });
    }

    const now = dayjs.utc().toISOString();
    const consentIp = getRequestIp(req);
    const defaultTimezone = process.env.DEFAULT_TIMEZONE || 'America/New_York';

    const upsertUserTx = db.transaction((phoneE164, consentTimestamp, ipAddress, timezoneValue) => {
      const existing = db.prepare('SELECT id FROM users WHERE phone_e164 = ?').get(phoneE164);

      if (existing) {
        db.prepare(`
          UPDATE users
          SET status = 'active',
              step = 'ASK_FIRST_NAME',
              consent_timestamp = ?,
              consent_ip = ?,
              subscribed = 1,
              timezone = ?,
              first_name = NULL,
              last_name = NULL,
              frequency_preference = NULL,
              preferred_morning_time = NULL,
              updated_at = ?
          WHERE id = ?
        `).run(consentTimestamp, ipAddress, timezoneValue, consentTimestamp, existing.id);
        return existing.id;
      }

      const insert = db.prepare(`
        INSERT INTO users (
          phone_e164, status, step, consent_timestamp, consent_ip,
          subscribed, timezone, created_at, updated_at
        ) VALUES (?, 'active', 'ASK_FIRST_NAME', ?, ?, 1, ?, ?, ?)
      `);

      const created = insert.run(phoneE164, consentTimestamp, ipAddress, timezoneValue, consentTimestamp, consentTimestamp);
      return Number(created.lastInsertRowid);
    });

    let userId;
    try {
      userId = upsertUserTx(phone, now, consentIp, defaultTimezone);
    } catch (error) {
      console.error('Signup DB transaction failed', {
        operation: 'upsert users',
        phone,
        error: error.message
      });
      return res.status(500).json({ error: 'We could not complete signup right now. Please try again.' });
    }

    // Signup intentionally avoids related inserts to prevent FK races.
    const firstPrompt = 'Hey! I\'m Victor - your accountability pal. What\'s your first name?';
    const smsResult = await sendSms(phone, firstPrompt);
    if (smsResult.status === 'failed') {
      console.error('Twilio send failed on signup first prompt', {
        userId,
        phone,
        error: smsResult.error
      });
    }

    return res.json({ success: true, message: 'signup_complete' });
  } catch (error) {
    console.error('Signup request failed', { error: error.message });
    return res.status(500).json({ error: 'We could not complete signup right now. Please try again.' });
  }
});

app.post('/webhooks/twilio/sms', async (req, res) => {
  const shouldValidate = (process.env.VALIDATE_TWILIO_SIGNATURE || 'false').toLowerCase() === 'true';
  if (shouldValidate) {
    const signature = req.get('X-Twilio-Signature') || '';
    const authToken = process.env.TWILIO_AUTH_TOKEN || '';
    const webhookUrl = `${process.env.BASE_URL || `http://localhost:${port}`}${req.originalUrl}`;
    const valid = twilio.validateRequest(authToken, signature, webhookUrl, req.body);

    if (!valid) {
      return res.status(403).send('Invalid Twilio signature');
    }
  }

  const from = normalizePhone(req.body.From || '');
  const body = (req.body.Body || '').trim();
  const keyword = normalizeKeyword(body);
  const now = dayjs.utc().toISOString();
  const twiml = new twilio.twiml.MessagingResponse();

  if (!from) {
    twiml.message(`${appName}: We could not read your phone number. Reply HELP for support at ${contactEmail}.`);
    return res.type('text/xml').send(twiml.toString());
  }

  const user = db.prepare('SELECT * FROM users WHERE phone_e164 = ?').get(from);
  const userId = user ? user.id : null;

  db.prepare(
    'INSERT INTO inbound_messages (user_id, from_phone, body, normalized_keyword, received_at) VALUES (?, ?, ?, ?, ?)'
  ).run(userId, from, body, keyword, now);

  if (isStopKeyword(body)) {
    if (user) {
      db.prepare("UPDATE users SET subscribed = 0, status = 'unsubscribed', step = 'STOPPED', updated_at = ? WHERE id = ?").run(
        now,
        user.id
      );
    }

    twiml.message(`You are unsubscribed from ${appName} SMS alerts and will receive no further messages.`);
    return res.type('text/xml').send(twiml.toString());
  }

  if (keyword === 'HELP') {
    twiml.message(`${appName} support: email ${contactEmail}. Reply STOP to unsubscribe from SMS.`);
    return res.type('text/xml').send(twiml.toString());
  }

  if (!user) {
    twiml.message(`Please sign up at ${(process.env.BASE_URL || `http://localhost:${port}`)} to start.`);
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.subscribed !== 1 || user.status !== 'active') {
    twiml.message(`You are currently unsubscribed. Sign up again on the website to restart.`);
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.step === 'ASK_FIRST_NAME') {
    const firstName = body.slice(0, 40).trim();
    if (!firstName) {
      twiml.message('Please reply with your first name.');
      return res.type('text/xml').send(twiml.toString());
    }

    db.prepare("UPDATE users SET first_name = ?, step = 'ASK_LAST_NAME', updated_at = ? WHERE id = ?").run(
      firstName,
      now,
      user.id
    );
    twiml.message(`Nice to meet you, ${firstName}. What's your last name?`);
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.step === 'ASK_LAST_NAME') {
    const lastName = body.slice(0, 40).trim();
    if (!lastName) {
      twiml.message('Please reply with your last name.');
      return res.type('text/xml').send(twiml.toString());
    }

    db.prepare("UPDATE users SET last_name = ?, step = 'ASK_FREQUENCY', updated_at = ? WHERE id = ?").run(
      lastName,
      now,
      user.id
    );

    twiml.message('How often do you want to hear from me each day? Reply 1, 2, or 3.');
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.step === 'ASK_FREQUENCY') {
    const frequency = parseFrequency(body);
    if (!frequency) {
      twiml.message('Please reply with 1, 2, or 3. 1=morning only, 2=morning+evening, 3=morning+midday+evening.');
      return res.type('text/xml').send(twiml.toString());
    }

    db.prepare("UPDATE users SET frequency_preference = ?, step = 'ASK_MORNING_TIME', updated_at = ? WHERE id = ?").run(
      frequency,
      now,
      user.id
    );

    twiml.message('One more thing... when do you usually start your day?');
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.step === 'ASK_MORNING_TIME') {
    const preferredMorningTime = parseMorningTimeToHHMM(body);
    if (!preferredMorningTime) {
      twiml.message('Please reply with a time like 7am, 7:30am, or 07:30.');
      return res.type('text/xml').send(twiml.toString());
    }

    db.prepare("UPDATE users SET preferred_morning_time = ?, step = 'ACTIVE', updated_at = ? WHERE id = ?").run(
      preferredMorningTime,
      now,
      user.id
    );

    const userTz = user.timezone || process.env.DEFAULT_TIMEZONE || 'America/New_York';
    ensureSchedulesForDate(dayjs().tz(userTz).format('YYYY-MM-DD'));

    twiml.message('Perfect. You are all set. I will text you on your schedule. Reply STOP to unsubscribe, HELP for help.');
    return res.type('text/xml').send(twiml.toString());
  }

  if (user.step === 'AWAITING_DAILY_GOALS') {
    const goals = extractThreeGoals(body);
    if (goals.length < 3) {
      twiml.message('Please send 3 goals separated by commas or new lines.');
      return res.type('text/xml').send(twiml.toString());
    }

    const steps = await generateSimpleStepsForGoals(goals);

    db.prepare('INSERT INTO goals (user_id, goal_text, plan_json, created_at) VALUES (?, ?, ?, ?)').run(
      user.id,
      goals.join(' | '),
      JSON.stringify(steps),
      now
    );

    for (const stepText of steps) {
      await sendAndLog(user.id, user.phone_e164, stepText, 'goal_step');
    }

    db.prepare("UPDATE users SET step = 'ACTIVE', updated_at = ? WHERE id = ?").run(now, user.id);

    twiml.message('Great goals. I just sent your 3 tiny action steps.');
    return res.type('text/xml').send(twiml.toString());
  }

  twiml.message('Got it. I am tracking your progress. Reply STOP to unsubscribe, HELP for help.');
  return res.type('text/xml').send(twiml.toString());
});

app.get('/health', (_req, res) => {
  res.json({ ok: true, timestamp: dayjs.utc().toISOString() });
});

app.listen(port, () => {
  console.log(`Server running at http://localhost:${port}`);

  const tz = process.env.DEFAULT_TIMEZONE || 'America/New_York';
  ensureSchedulesForDate(dayjs().tz(tz).format('YYYY-MM-DD'));

  setInterval(async () => {
    try {
      ensureSchedulesForDate(dayjs().tz(tz).format('YYYY-MM-DD'));
      await processDueMessages();
    } catch (error) {
      console.error('Scheduler error:', error.message);
    }
  }, 60 * 1000);
});
