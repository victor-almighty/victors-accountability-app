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
const simulatorEnabled =
  (process.env.ENABLE_DEV_SIMULATOR || '').toLowerCase() === 'true' || process.env.NODE_ENV !== 'production';

app.use(express.json());
app.use(express.urlencoded({ extended: false }));
app.get('/simulator', (req, res) => {
  if (!simulatorEnabled) return res.status(404).send('Not found');
  return res.sendFile(path.join(process.cwd(), 'public', 'simulator.html'));
});

app.get('/simulator.html', (req, res) => {
  if (!simulatorEnabled) return res.status(404).send('Not found');
  return res.sendFile(path.join(process.cwd(), 'public', 'simulator.html'));
});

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

const INITIAL_ONBOARDING_PROMPT = [
  "Hey, I'm Victor.",
  'I help you stay accountable to the things that matter most.',
  'We keep it simple. Three goals a day.',
  "So I can address you properly, what's your name? Example: John Doe"
].join(' ');

function parseFullName(value) {
  const trimmed = String(value || '').trim().replace(/\s+/g, ' ');
  if (!trimmed) return { firstName: null, lastName: null };
  const parts = trimmed.split(' ');
  const firstName = parts.shift() || null;
  const lastName = parts.join(' ').trim() || null;
  return { firstName, lastName };
}

function isAffirmative(value) {
  const v = String(value || '').trim().toLowerCase();
  return ['yes', 'y', 'yeah', 'yep', 'correct', 'right'].includes(v);
}

function isNegative(value) {
  const v = String(value || '').trim().toLowerCase();
  return ['no', 'n', 'nope', 'nah', 'wrong'].includes(v);
}

function parseGoalsDraft(raw) {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.map((x) => String(x).trim()).filter(Boolean);
  } catch (_) {
    return [];
  }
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
    .replace(/\s+\band\b\s+/gi, ', ')
    .replace(/\n+/g, '\n');

  const parts = normalized
    .split(/\n|,|;/)
    .map((item) => item.trim())
    .filter(Boolean);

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

function logOutboundMessage({ userId, toPhone, body, messageType, status = 'simulated', providerSid = null, error = null }) {
  db.prepare(`
    INSERT INTO outbound_messages (user_id, to_phone, body, message_type, provider_sid, status, error_message, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `).run(userId, toPhone, body, messageType, providerSid, status, error, dayjs.utc().toISOString());
}

function buildDailyMessageBody(type, firstName) {
  if (type === 'morning') {
    return `Good morning, ${firstName || 'friend'} ☀️ What 3 things do you want to achieve today?`;
  }
  if (type === 'midday') {
    return 'Midday check-in: How is your day going so far? Reply with a quick update.';
  }
  return 'Evening recap: What did you get done today, and what is first tomorrow?';
}

async function deliverMessage({ userId, toPhone, body, messageType, source }) {
  if (source === 'simulator') {
    logOutboundMessage({ userId, toPhone, body, messageType, status: 'simulated' });
    return { sid: null, status: 'simulated', error: null };
  }
  return sendAndLog(userId, toPhone, body, messageType);
}

async function handleInboundMessage({ from, body, source = 'twilio' }) {
  const keyword = normalizeKeyword(body);
  const now = dayjs.utc().toISOString();

  if (!from) {
    return {
      reply: `${appName}: We could not read your phone number. Reply HELP for support at ${contactEmail}.`,
      generatedSteps: []
    };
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
    return {
      reply: `You are unsubscribed from ${appName} SMS alerts and will receive no further messages.`,
      generatedSteps: []
    };
  }

  if (keyword === 'HELP') {
    return {
      reply: `${appName} support: email ${contactEmail}. Reply STOP to unsubscribe from SMS.`,
      generatedSteps: []
    };
  }

  if (!user) {
    return {
      reply: `Please sign up at ${(process.env.BASE_URL || `http://localhost:${port}`)} to start.`,
      generatedSteps: []
    };
  }

  if (user.subscribed !== 1 || user.status !== 'active') {
    return {
      reply: 'You are currently unsubscribed. Sign up again on the website to restart.',
      generatedSteps: []
    };
  }

  // Backward-compatible migration from old onboarding steps to the new one.
  if (['ASK_FIRST_NAME', 'ASK_LAST_NAME', 'ASK_FREQUENCY', 'ASK_MORNING_TIME'].includes(user.step)) {
    db.prepare("UPDATE users SET step = 'ASK_FULL_NAME', onboarding_goals_draft = NULL, updated_at = ? WHERE id = ?").run(
      now,
      user.id
    );
    return { reply: INITIAL_ONBOARDING_PROMPT, generatedSteps: [] };
  }

  if (user.step === 'ASK_FULL_NAME') {
    const { firstName, lastName } = parseFullName(body);
    if (!firstName || !lastName) {
      return {
        reply: "Please send both first and last name. Example: John Doe",
        generatedSteps: []
      };
    }

    db.prepare(
      "UPDATE users SET first_name = ?, last_name = ?, step = 'ASK_NAME_CONFIRMATION', onboarding_goals_draft = NULL, updated_at = ? WHERE id = ?"
    ).run(firstName, lastName, now, user.id);

    return {
      reply: `Just to make sure, your name is ${firstName} ${lastName}? Reply YES or NO.`,
      generatedSteps: []
    };
  }

  if (user.step === 'ASK_NAME_CONFIRMATION') {
    if (isAffirmative(body)) {
      db.prepare("UPDATE users SET step = 'ASK_GOALS_TODAY', updated_at = ? WHERE id = ?").run(now, user.id);
      return {
        reply: `Nice to meet you, ${user.first_name}.\nWhat are three things you want to accomplish today?`,
        generatedSteps: []
      };
    }

    if (isNegative(body)) {
      db.prepare("UPDATE users SET step = 'ASK_FULL_NAME', first_name = NULL, last_name = NULL, updated_at = ? WHERE id = ?").run(
        now,
        user.id
      );
      return {
        reply: "No problem. Please send your full name again. Example: John Doe",
        generatedSteps: []
      };
    }

    return {
      reply: `Please reply YES or NO. I have: ${user.first_name || ''} ${user.last_name || ''}`.trim(),
      generatedSteps: []
    };
  }

  if (user.step === 'ASK_GOALS_TODAY' || user.step === 'AWAITING_DAILY_GOALS') {
    const draft = parseGoalsDraft(user.onboarding_goals_draft);
    const incoming = extractThreeGoals(body);
    const combined = [...draft, ...incoming].slice(0, 3);

    if (combined.length < 3) {
      const missingCount = 3 - combined.length;
      db.prepare('UPDATE users SET onboarding_goals_draft = ?, updated_at = ? WHERE id = ?').run(
        JSON.stringify(combined),
        now,
        user.id
      );
      return { reply: `Got it. Give me ${missingCount} more.`, generatedSteps: [] };
    }

    const goals = combined.slice(0, 3);
    const steps = await generateSimpleStepsForGoals(goals);

    db.prepare('INSERT INTO goals (user_id, goal_text, plan_json, created_at) VALUES (?, ?, ?, ?)').run(
      user.id,
      goals.join(' | '),
      JSON.stringify(steps),
      now
    );

    // Send one message at a time: reply now + two follow-ups + final check-in note.
    const reply = steps[0] || 'Here is your first plan step.';
    const followUpSteps = steps.slice(1);
    for (const stepText of followUpSteps) {
      await deliverMessage({
        userId: user.id,
        toPhone: user.phone_e164,
        body: stepText,
        messageType: 'goal_step',
        source
      });
    }
    await deliverMessage({
      userId: user.id,
      toPhone: user.phone_e164,
      body: "I'll check in later today.",
      messageType: 'post_plan_checkin',
      source
    });

    db.prepare("UPDATE users SET step = 'ACTIVE', onboarding_goals_draft = NULL, updated_at = ? WHERE id = ?").run(
      now,
      user.id
    );

    return { reply, generatedSteps: followUpSteps };
  }

  return { reply: 'Got it. I am tracking your progress. Reply STOP to unsubscribe, HELP for help.', generatedSteps: [] };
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
              step = 'ASK_FULL_NAME',
              consent_timestamp = ?,
              consent_ip = ?,
              subscribed = 1,
              timezone = ?,
              first_name = NULL,
              last_name = NULL,
              frequency_preference = NULL,
              preferred_morning_time = NULL,
              onboarding_goals_draft = NULL,
              updated_at = ?
          WHERE id = ?
        `).run(consentTimestamp, ipAddress, timezoneValue, consentTimestamp, existing.id);
        return existing.id;
      }

      const insert = db.prepare(`
        INSERT INTO users (
          phone_e164, status, step, consent_timestamp, consent_ip,
          subscribed, timezone, created_at, updated_at
        ) VALUES (?, 'active', 'ASK_FULL_NAME', ?, ?, 1, ?, ?, ?)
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
    const smsResult = await sendSms(phone, INITIAL_ONBOARDING_PROMPT);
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
  const twiml = new twilio.twiml.MessagingResponse();
  const { reply } = await handleInboundMessage({ from, body, source: 'twilio' });
  twiml.message(reply);
  return res.type('text/xml').send(twiml.toString());
});

app.get('/api/dev/simulator-status', (_req, res) => {
  return res.json({ enabled: simulatorEnabled });
});

app.post('/api/dev/simulate-sms', async (req, res) => {
  if (!simulatorEnabled) return res.status(404).json({ error: 'Not found' });

  try {
    const from = normalizePhone(req.body.from);
    const body = String(req.body.body || '').trim();

    if (!from) {
      return res.status(400).json({ error: 'Provide a valid US phone number in `from`.' });
    }
    if (!body) {
      return res.status(400).json({ error: 'Message body is required.' });
    }

    const result = await handleInboundMessage({ from, body, source: 'simulator' });

    // Persist simulator replies so chat history mirrors real conversation flow.
    const user = db.prepare('SELECT id, phone_e164 FROM users WHERE phone_e164 = ?').get(from);
    if (user && result.reply) {
      logOutboundMessage({
        userId: user.id,
        toPhone: user.phone_e164,
        body: result.reply,
        messageType: 'simulator_reply',
        status: 'simulated'
      });
    }

    return res.json({ ok: true, from, reply: result.reply, generatedSteps: result.generatedSteps || [] });
  } catch (error) {
    console.error('Dev simulator failed', { error: error.message });
    return res.status(500).json({ error: 'Simulator failed. Please retry.' });
  }
});

app.get('/api/dev/messages', (req, res) => {
  if (!simulatorEnabled) return res.status(404).json({ error: 'Not found' });

  const phone = normalizePhone(req.query.phone);
  if (!phone) return res.status(400).json({ error: 'Valid phone query param is required.' });

  const user = db.prepare('SELECT id, phone_e164, step, status FROM users WHERE phone_e164 = ?').get(phone);
  if (!user) return res.json({ ok: true, user: null, inbound: [], outbound: [] });

  const inbound = db
    .prepare('SELECT body, normalized_keyword, received_at FROM inbound_messages WHERE user_id = ? ORDER BY id ASC LIMIT 100')
    .all(user.id);
  const outbound = db
    .prepare(
      'SELECT body, message_type, status, error_message, created_at FROM outbound_messages WHERE user_id = ? ORDER BY id ASC LIMIT 100'
    )
    .all(user.id);

  const timeline = [
    ...outbound.map((m) => ({
      side: 'victor',
      body: m.body,
      at: m.created_at,
      messageType: m.message_type,
      status: m.status
    })),
    ...inbound.map((m) => ({
      side: 'user',
      body: m.body,
      at: m.received_at,
      messageType: 'inbound',
      status: 'received'
    }))
  ].sort((a, b) => (a.at < b.at ? -1 : a.at > b.at ? 1 : 0));

  return res.json({ ok: true, user, inbound, outbound, timeline });
});

app.post('/api/dev/trigger', async (req, res) => {
  if (!simulatorEnabled) return res.status(404).json({ error: 'Not found' });

  try {
    const phone = normalizePhone(req.body.phone);
    const type = String(req.body.type || '').trim().toLowerCase();
    if (!phone) return res.status(400).json({ error: 'Provide a valid US phone number in `phone`.' });
    if (!['morning', 'midday', 'evening'].includes(type)) {
      return res.status(400).json({ error: 'type must be morning, midday, or evening.' });
    }

    const user = db.prepare('SELECT id, first_name, phone_e164, subscribed, status FROM users WHERE phone_e164 = ?').get(phone);
    if (!user) return res.status(404).json({ error: 'User not found. Sign up first on the main page.' });
    if (user.subscribed !== 1 || user.status !== 'active') {
      return res.status(400).json({ error: 'User is not active/subscribed.' });
    }

    const body = buildDailyMessageBody(type, user.first_name);
    await deliverMessage({
      userId: user.id,
      toPhone: user.phone_e164,
      body,
      messageType: type,
      source: 'simulator'
    });

    if (type === 'morning') {
      db.prepare("UPDATE users SET step = 'AWAITING_DAILY_GOALS', updated_at = ? WHERE id = ?").run(
        dayjs.utc().toISOString(),
        user.id
      );
    }

    return res.json({ ok: true, reply: body });
  } catch (error) {
    console.error('Dev trigger failed', { error: error.message });
    return res.status(500).json({ error: 'Trigger failed. Please retry.' });
  }
});

app.post('/api/dev/reset-user', (req, res) => {
  if (!simulatorEnabled) return res.status(404).json({ error: 'Not found' });

  try {
    const phone = normalizePhone(req.body.phone);
    if (!phone) return res.status(400).json({ error: 'Provide a valid US phone number in `phone`.' });

    const user = db.prepare('SELECT id, timezone FROM users WHERE phone_e164 = ?').get(phone);
    if (!user) return res.status(404).json({ error: 'User not found. Start/Reset first.' });

    const tz = user.timezone || process.env.DEFAULT_TIMEZONE || 'America/New_York';
    const startUtc = dayjs().tz(tz).startOf('day').utc().toISOString();
    const endUtc = dayjs().tz(tz).endOf('day').utc().toISOString();
    const now = dayjs.utc().toISOString();

    const tx = db.transaction(() => {
      db.prepare('DELETE FROM inbound_messages WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM outbound_messages WHERE user_id = ?').run(user.id);
      db.prepare('DELETE FROM goals WHERE user_id = ? AND created_at >= ? AND created_at <= ?').run(
        user.id,
        startUtc,
        endUtc
      );
      db.prepare(`
        UPDATE users
        SET status = 'active',
            step = 'ASK_FULL_NAME',
            subscribed = 1,
            first_name = NULL,
            last_name = NULL,
            frequency_preference = NULL,
            preferred_morning_time = NULL,
            onboarding_goals_draft = NULL,
            updated_at = ?
        WHERE id = ?
      `).run(now, user.id);
    });
    tx();

    logOutboundMessage({
      userId: user.id,
      toPhone: phone,
      body: INITIAL_ONBOARDING_PROMPT,
      messageType: 'simulator_reply',
      status: 'simulated'
    });

    return res.json({ ok: true });
  } catch (error) {
    console.error('Dev reset failed', { error: error.message });
    return res.status(500).json({ error: 'Reset failed. Please retry.' });
  }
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
