# Victor's Accountability App

Phone-only web signup + SMS-driven onboarding and daily accountability loop.

## What changed

- Website onboarding is now one step only:
  - phone number input (US format accepted, normalized to E.164)
  - required consent checkbox
  - Get Started button
- Website no longer collects name, email, age, timezone, preferred time, or goals.
- Backend now creates users with SMS onboarding state:
  - `status='active'`
  - `step='ASK_FULL_NAME'`
  - `consent_timestamp`
  - `consent_ip`
- Immediately after signup, app sends:
  - onboarding intro + full-name request
- SMS onboarding flow:
  1. Full name
  2. Three goals for today
  3. Three short plan messages (one per goal) + “I'll check in later today.”
- Daily loop tools in simulator:
  - Trigger Morning / Midday / Evening buttons for quick testing
- STOP/HELP handling remains active and immediate.

## Run locally

1. Install deps:
```bash
npm install
```

2. Create env file:
```bash
cp .env.example .env
```

3. Fill `.env` values (Twilio/OpenAI/etc.).

4. Start server:
```bash
npm run dev
```

5. Open:
- `http://localhost:3000`

## Twilio webhook

Set incoming message webhook to:
- `https://YOUR_DOMAIN/webhooks/twilio/sms`

For local testing:
```bash
ngrok http 3000
```
Use ngrok URL + `/webhooks/twilio/sms` in Twilio Console.

## Web SMS Simulator (for A2P wait time)

The simulator lets you run the same inbound conversation handler used by Twilio, but fully on the web UI.

### Enable

- In `.env`, set:
  - `ENABLE_DEV_SIMULATOR=true`
- In production, set it to `false` unless you explicitly want it exposed.

When disabled:
- `/simulator` returns `404`
- `/api/dev/*` endpoints return `404`
- Footer “Simulator (dev)” link stays hidden

### Open

- Start app:
```bash
npm start
```
- Open:
  - `http://localhost:3000/simulator`

### How to use

1. Enter a test US phone number.
2. Click **Start / Reset User**.
3. Chat in the message box (press Enter or Send).
4. Use trigger buttons to force daily events:
   - **Trigger Morning**
   - **Trigger Midday**
   - **Trigger Evening**
5. Use **Load History** anytime to reload timeline from DB logs.

### Example test script

Type these in order:

1. Click **Start / Reset User**
2. Send: `John Doe`
3. Send: `wash my car, call my mom and go on a run`

Expected:
- Victor asks for full name once.
- Victor asks for 3 goals.
- Victor sends 3 short goal plan messages (one per goal) plus:
  - `I'll check in later today.`

### Dev endpoints

- `POST /api/dev/simulate-sms`
  - body: `{ "from": "+1XXXXXXXXXX", "body": "message text" }`
  - returns: `{ ok, reply, generatedSteps }`
- `GET /api/dev/messages?phone=+1XXXXXXXXXX`
  - returns user state plus inbound/outbound logs and merged timeline
- `POST /api/dev/trigger`
  - body: `{ "phone": "+1XXXXXXXXXX", "type": "morning|midday|evening" }`
  - sends simulated Victor daily prompts and updates step for morning flow
