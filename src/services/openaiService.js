const OpenAI = require('openai');

const client = new OpenAI({ apiKey: process.env.OPENAI_API_KEY });

function fallbackSteps(goals) {
  return goals.slice(0, 3).map((goal, index) => `Goal ${index + 1}: Pick one tiny first step for "${goal}" and do it now.`);
}

async function generateSimpleStepsForGoals(goals) {
  const cleanGoals = goals.map((goal) => goal.trim()).filter(Boolean).slice(0, 3);
  if (!cleanGoals.length) return [];

  if (!process.env.OPENAI_API_KEY) {
    return fallbackSteps(cleanGoals);
  }

  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const prompt = [
    'You are Victor, a simple accountability coach.',
    'Return JSON: {"steps": ["...", "...", "..."]}.',
    'Write exactly 3 short SMS step messages, one for each goal.',
    'Use 5th-grade reading level. Keep each step under 140 characters.',
    'Be direct and practical.',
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
