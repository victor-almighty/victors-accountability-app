const twilio = require('twilio');

const accountSid = process.env.TWILIO_ACCOUNT_SID;
const authToken = process.env.TWILIO_AUTH_TOKEN;
const fromPhone = process.env.TWILIO_PHONE_NUMBER;

const client = accountSid && authToken ? twilio(accountSid, authToken) : null;

async function sendSms(to, body) {
  if (!client || !fromPhone) {
    return {
      sid: null,
      status: 'skipped',
      error: 'Twilio credentials missing, SMS not sent.'
    };
  }

  try {
    const result = await client.messages.create({
      from: fromPhone,
      to,
      body
    });

    return {
      sid: result.sid,
      status: result.status || 'queued',
      error: null
    };
  } catch (error) {
    return {
      sid: null,
      status: 'failed',
      error: error.message
    };
  }
}

module.exports = {
  sendSms
};
