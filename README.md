# Victor's Accountability App

Phone-only web signup + SMS-driven onboarding and daily accountability loop.

## What changed

- Website onboarding is now one step only:
  - phone number input (E.164)
  - required consent checkbox
  - Get Started button
- Website no longer collects name, email, age, timezone, preferred time, or goals.
- Backend now creates users with SMS onboarding state:
  - `status='active'`
  - `step='ASK_FIRST_NAME'`
  - `consent_timestamp`
  - `consent_ip`
- Immediately after signup, app sends:
  - `Hey! I'm Victor - your accountability pal. What's your first name?`
- SMS onboarding flow:
  1. First name
  2. Last name
  3. Frequency (`1`, `2`, `3`)
  4. Preferred morning time
- Daily loop:
  - Morning prompt asks for 3 goals
  - User reply is converted into 3 short step texts (OpenAI)
  - Check-ins sent by frequency preference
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
