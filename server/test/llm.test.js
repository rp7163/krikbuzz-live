// Two free LLM providers, one chain: Gemini first (its free tier allows ~1M
// tokens/min vs Groq's 8k), Groq as the safety net when Gemini is rate-limited.
import test from 'node:test';
import assert from 'node:assert/strict';

process.env.LLM_PROVIDER = 'auto';
process.env.GEMINI_API_KEY = 'gemini-test-key';
process.env.GROQ_API_KEY = 'groq-test-key';
process.env.OPENROUTER_API_KEY = '';
process.env.GEMINI_MODEL = '';
process.env.GROQ_MODEL = '';

const config = (await import('../src/config.js')).default;
const provider = await import('../src/services/ai/provider.js');

const json = (body, status = 200) => ({
  ok: status < 400,
  status,
  json: async () => body,
  text: async () => JSON.stringify(body),
});

const geminiAnswer = (text) => json({ candidates: [{ content: { parts: [{ text }] } }] });
const openaiAnswer = (text) => json({ choices: [{ message: { content: text } }] });

const GEMINI_DISCOVERY = {
  models: [
    { name: 'models/gemini-2.5-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/gemini-2.0-flash', supportedGenerationMethods: ['generateContent'] },
    { name: 'models/text-embedding-004', supportedGenerationMethods: ['embedContent'] },
  ],
};

/** Routes each call by URL and records it. */
function mock({ gemini = () => geminiAnswer('from gemini'), groq = () => openaiAnswer('from groq') } = {}) {
  const calls = [];
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    const body = opts.body ? JSON.parse(opts.body) : null;
    calls.push({ url: u, body });
    if (u.includes('generativelanguage') && u.includes('/models?')) return json(GEMINI_DISCOVERY);
    if (u.endsWith('/models')) return json({ data: [{ id: 'openai/gpt-oss-120b' }] });
    if (u.includes('generativelanguage')) return gemini(body?.model);
    return groq(body?.model);
  };
  return calls;
}

test('auto puts Gemini first and speaks its REST dialect correctly', async () => {
  provider._resetLlmState();
  const calls = mock();

  const text = await provider.generate({ system: 'be terse', user: 'describe the ball', timeoutMs: 5000 });
  assert.equal(text, 'from gemini');
  assert.deepEqual(provider.providerChain(), ['gemini', 'groq'], 'Gemini first, Groq as fallback');

  const call = calls.find((c) => c.url.includes('generativelanguage') && c.url.includes(':generateContent'));
  assert.match(call.url, /^https:\/\/generativelanguage\.google\.com\/v1beta\/models\/gemini-2\.5-flash:generateContent\?key=gemini-test-key$/);
  assert.equal(call.body.systemInstruction.parts[0].text, 'be terse', 'system prompt uses systemInstruction');
  assert.equal(call.body.contents[0].parts[0].text, 'describe the ball');
  assert.ok(call.body.generationConfig.maxOutputTokens > 0);
  assert.ok(!calls.some((c) => c.url.includes('api.groq.com')), 'Groq is not touched while Gemini works');
});

test('Gemini hitting its quota fails over to Groq instead of going dark', async () => {
  provider._resetLlmState();
  const calls = mock({
    gemini: () => json({ error: { code: 429, message: 'Resource has been exhausted' } }, 429),
  });

  const text = await provider.generate({ system: 's', user: 'u', timeoutMs: 5000 });
  assert.equal(text, 'from groq', 'a rate-limited Gemini must not disable AI features');
  assert.ok(calls.some((c) => c.url.includes('generativelanguage')));
  assert.ok(calls.some((c) => c.url.includes('api.groq.com')));
  assert.equal(provider.llmDebug().model, 'openai/gpt-oss-120b');
});

test('both providers exhausted returns null and never throws', async () => {
  provider._resetLlmState();
  mock({
    gemini: () => json({ error: { code: 429, message: 'quota' } }, 429),
    groq: () => json({ error: { code: 429, message: 'quota' } }, 429),
  });
  assert.equal(await provider.generate({ system: 's', user: 'u', timeoutMs: 3000 }), null);
});

test('a retired Gemini model is skipped for the next live one', async () => {
  provider._resetLlmState();
  mock({
    gemini: (model) =>
      model === 'gemini-2.5-flash'
        ? json({ error: { code: 404, message: 'models/gemini-2.5-flash is not found' } }, 404)
        : geminiAnswer('from the older flash'),
  });

  const text = await provider.generate({ system: 's', user: 'u', timeoutMs: 5000 });
  assert.equal(text, 'from the older flash');
  assert.ok(provider.llmDebug().retired.includes('gemini-2.5-flash'));
});

test('pinning LLM_PROVIDER=gemini disables the fallback on purpose', async () => {
  provider._resetLlmState();
  const original = config.llm.provider;
  config.llm.provider = 'gemini';
  try {
    const calls = mock({ gemini: () => json({ error: { code: 429, message: 'quota' } }, 429) });
    assert.deepEqual(provider.providerChain(), ['gemini']);
    assert.equal(await provider.generate({ system: 's', user: 'u', timeoutMs: 3000 }), null);
    assert.ok(!calls.some((c) => c.url.includes('api.groq.com')));
  } finally {
    config.llm.provider = original;
  }
});
