const OpenAI = require('openai');

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

function fallbackSteps(goals) {
  return goals.slice(0, 3).map(
    (goal) => `For "${goal}": 1) Start with 5 minutes. 2) Finish one small part. 3) Mark it done.`
  );
}

async function generateSimpleStepsForGoals(goals) {
  const cleanGoals = goals.map((goal) => goal.trim()).filter(Boolean).slice(0, 3);
  if (!cleanGoals.length) return [];

  if (!process.env.OPENAI_API_KEY) {
    return fallbackSteps(cleanGoals);
  }

  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const prompt = [
    'You are Victor, a calm accountability coach.',
    'Return JSON: {"steps": ["...", "...", "..."]}.',
    'Write exactly 3 short SMS messages, one per goal.',
    'Each message must include 2 to 4 short action steps.',
    'Use 5th-grade reading level.',
    'Keep each message concise and practical, no lecture.',
    'Human tone, calm and direct.',
    `Goals: ${JSON.stringify(cleanGoals)}`
  ].join('\n');

  const completion = await client.chat.completions.create({
    model,
    temperature: 0.2,
    response_format: { type: 'json_object' },
    messages: [{ role: 'user', content: prompt }]
  });

  const content = completion.choices?.[0]?.message?.content || '{}';
  const parsed = JSON.parse(content);
  const steps = Array.isArray(parsed.steps) ? parsed.steps.map((step) => String(step).trim()).filter(Boolean) : [];

  if (steps.length !== 3) {
    return fallbackSteps(cleanGoals);
  }

  return steps;
}

module.exports = {
  generateSimpleStepsForGoals
};
