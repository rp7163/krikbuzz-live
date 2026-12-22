// The LLM adapter must survive provider model retirements. Groq shut down
// llama-3.3-70b-versatile on 2026-08-16 and answered with
//   {"error":{"code":"model_not_found"}}
// so these tests mock that exact response shape and assert we recover.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LLM_PROVIDER = 'groq';
process.env.GROQ_API_KEY = 'test-key';
process.env.GROQ_MODEL = '';
process.env.GEMINI_API_KEY = '';
process.env.OPENROUTER_API_KEY = '';

const provider = await import('../src/services/ai/provider.js');

const json = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const retired = (model) =>
  json(
    {
      error: {
        message: `The model \`${model}\` does not exist or you do not have access to it.`,
        type: 'invalid_request_error',
        code: 'model_not_found',
      },
    },
    404
  );

const completion = (text) => json({ choices: [{ message: { content: text } }] });

/** Records every request so we can assert what was sent. */
function mockFetch({ models, respond }) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url: String(url), method: opts.method || 'GET', body });
    if (String(url).endsWith('/models')) return json({ data: models.map((id) => ({ id })) });
    return respond(body.model);
  };
  return calls;
}

test('discovers the key\'s real models and picks the best one', async () => {
  provider._resetLlmState();
  const calls = mockFetch({
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'whisper-large-v3'],
    respond: () => completion('SIX! What a hit.'),
  });

  const text = await provider.generate({ system: 's', user: 'u' });
  assert.equal(text, 'SIX! What a hit.');
  assert.equal(calls[0].url, 'https://api.groq.com/openai/v1/models');
  const used = calls.find((c) => c.url.includes('/chat/completions')).body.model;
  assert.equal(used, 'openai/gpt-oss-120b', 'prefers the flagship production model');
  assert.equal(provider.llmDebug().model, 'openai/gpt-oss-120b');
});

test('retries the next model when the first choice has been retired (model_not_found)', async () => {
  provider._resetLlmState();
  const calls = mockFetch({
    models: ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile'],
    // the best-ranked model is gone; the next one still answers
    respond: (model) => (model === 'openai/gpt-oss-20b' ? retired(model) : completion('Four runs.')),
  });

  const text = await provider.generate({ system: 's', user: 'u' });
  assert.equal(text, 'Four runs.');

  const modelsTried = calls.filter((c) => c.url.includes('/chat/completions')).map((c) => c.body.model);
  assert.deepEqual(modelsTried.slice(0, 2), ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile']);
  assert.ok(provider.llmDebug().retired.includes('openai/gpt-oss-20b'), 'retired model is remembered');
  assert.equal(provider.llmDebug().model, 'llama-3.3-70b-versatile', 'the working model is cached');
});

test('a hardcoded legacy model in env is skipped instead of breaking everything', async () => {
  provider._resetLlmState();
  process.env.GROQ_MODEL = 'llama-3.3-70b-versatile'; // what the old build shipped
  const calls = mockFetch({
    models: ['llama-3.3-70b-versatile', 'openai/gpt-oss-120b'],
    respond: (model) => (model.includes('llama-3.3') ? retired(model) : completion('Grounded line.')),
  });

  const text = await provider.generate({ system: 's', user: 'u' });
  assert.equal(text, 'Grounded line.');
  const tried = calls.filter((c) => c.url.includes('/chat/completions')).map((c) => c.body.model);
  assert.ok(tried.includes('openai/gpt-oss-120b'));
  process.env.GROQ_MODEL = '';
});

test('reasoning models get a token budget and low reasoning effort', async () => {
  provider._resetLlmState();
  const calls = mockFetch({ models: ['openai/gpt-oss-120b'], respond: () => completion('ok') });
  await provider.generate({ system: 's', user: 'u', json: true });
  const sent = calls.find((c) => c.url.includes('/chat/completions')).body;
  assert.equal(sent.model, 'openai/gpt-oss-120b');
  assert.ok(sent.max_tokens >= 800, 'reasoning tokens must not eat the whole budget');
  assert.equal(sent.reasoning_effort, 'low');
  assert.deepEqual(sent.response_format, { type: 'json_object' });
});

test('every model failing returns null and never throws (feed must not break)', async () => {
  provider._resetLlmState();
  mockFetch({ models: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b'], respond: (m) => retired(m) });
  const text = await provider.generate({ system: 's', user: 'u' });
  assert.equal(text, null);
});

test('a network error or timeout degrades quietly', async () => {
  provider._resetLlmState();
  globalThis.fetch = async (url) => {
    if (String(url).endsWith('/models')) return json({ data: [{ id: 'openai/gpt-oss-120b' }] });
    throw new Error('fetch failed');
  };
  assert.equal(await provider.generate({ system: 's', user: 'u' }), null);
});