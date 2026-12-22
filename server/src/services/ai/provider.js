// Thin, dependency-free LLM adapter. One interface, three free providers.
// Every call is optional: if there is no key (or the call fails/times out)
// callers fall back to deterministic, grounded output.
import config from '../../config.js';

const providers = {
  gemini: () => (config.llm.geminiKey ? { name: 'gemini' } : null),
  groq: () => (config.llm.groqKey ? { name: 'groq' } : null),
  openrouter: () => (config.llm.openrouterKey ? { name: 'openrouter' } : null),
};

export function activeProvider() {
  const wanted = config.llm.provider;
  if (wanted === 'none') return null;
  if (wanted !== 'auto') return providers[wanted]?.() || null;
  // auto: prefer the fastest free tier, then the others
  return providers.groq() || providers.gemini() || providers.openrouter() || null;
}

export const llmEnabled = () => activeProvider() !== null;

function withTimeout(promise, ms, label) {
  return Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms)),
  ]);
}

async function callGemini({ system, user, json, timeoutMs }) {
  const model = config.llm.geminiModel;
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${config.llm.geminiKey}`;
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: 320,
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
  };
  const res = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
}

async function callOpenAICompatible({ baseUrl, apiKey, model, system, user, json, timeoutMs }) {
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify({
      model,
      temperature: 0.7,
      max_tokens: 320,
      ...(json ? { response_format: { type: 'json_object' } } : {}),
      messages: [
        { role: 'system', content: system },
        { role: 'user', content: user },
      ],
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`llm ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content ?? '';
}

/** Returns the model's text, or null when unavailable. Never throws. */
export async function generate({ system, user, json = false, timeoutMs = config.llm.timeoutMs }) {
  const provider = activeProvider();
  if (!provider) return null;
  try {
    const run = (() => {
      switch (provider.name) {
        case 'gemini':
          return callGemini({ system, user, json, timeoutMs });
        case 'groq':
          return callOpenAICompatible({
            baseUrl: 'https://api.groq.com/openai/v1',
            apiKey: config.llm.groqKey,
            model: config.llm.groqModel,
            system,
            user,
            json,
            timeoutMs,
          });
        case 'openrouter':
          return callOpenAICompatible({
            baseUrl: 'https://openrouter.ai/api/v1',
            apiKey: config.llm.openrouterKey,
            model: config.llm.openrouterModel,
            system,
            user,
            json,
            timeoutMs,
          });
        default:
          return Promise.resolve(null);
      }
    })();
    const text = await withTimeout(run, timeoutMs + 500, 'llm');
    return text && text.trim() ? text.trim() : null;
  } catch (err) {
    // Degrade quietly: the ball feed must never wait on a model.
    console.warn('[llm] unavailable:', err.message);
    return null;
  }
}

export default { generate, activeProvider, llmEnabled };
