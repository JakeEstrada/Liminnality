const OPENAI_URL = 'https://api.openai.com/v1/chat/completions';

async function openaiChat(payload, { model: modelOverride } = {}) {
  const key = process.env.OPENAI_API_KEY;
  if (!key) {
    const err = new Error('OPENAI_API_KEY is not configured');
    err.code = 'NO_API_KEY';
    throw err;
  }
  const model = modelOverride || process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const res = await fetch(OPENAI_URL, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${key}`,
    },
    body: JSON.stringify({ ...payload, model }),
  });
  const text = await res.text();
  if (!res.ok) {
    const err = new Error(text || res.statusText || 'OpenAI request failed');
    err.status = res.status;
    throw err;
  }
  return JSON.parse(text);
}

module.exports = { openaiChat };
