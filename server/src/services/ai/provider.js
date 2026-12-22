// Thin, dependency-free LLM adapter for three free providers.
//
// Hard-won lesson baked in here: provider model IDs get retired (Groq shut down
// llama-3.3-70b-versatile on 2026-08-16). So the adapter never trusts a hardcoded
// model. It asks the provider which models the key can actually use, ranks them,
// and retries down the list when a model comes back as retired/unknown.
//
// Everything is optional and fail-soft: no key, bad key, retired model, timeout —
// the caller always gets `null` and falls back to the deterministic grounded path.
import config from '../../config.js';

const GROQ_BASE = 'https://api.groq.com/openai/v1';
const OPENROUTER_BASE = 'https://openrouter.ai/api/v1';
const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta';

// Reasoning models (gpt-oss, qwen3, gemini-flash thinking) spend tokens thinking,
// so a tiny max_tokens yields an empty answer. Give them room.
const TOKENS_REASONING = 900;
const TOKENS_DEFAULT = 400;

const isReasoningModel = (model) => /gpt-oss|qwen3|qwq|deepseek-r1|reason|thinking/i.test(model || '');

const state = {
  used: null, // { provider, model } that last answered — what health should show
  providerName: null, // which provider the caches below belong to
  chosen: null, // model id proven to work this process
  dead: new Set(), // ids that came back retired/unknown
  discovered: [], // ranked ids from the provider's /models endpoint
  discoveredAt: 0,
};

const providers = {
  gemini: () => (config.llm.geminiKey ? { name: 'gemini' } : null),
  groq: () => (config.llm.groqKey ? { name: 'groq' } : null),
  openrouter: () => (config.llm.openrouterKey ? { name: 'openrouter' } : null),
};

/**
 * Providers to try, in order. Every free tier has hard rate limits, so the point
 * of a chain is that one provider running dry is a hiccup, not an outage.
 * 'auto' puts Gemini first: its free tier carries far more token headroom than
 * Groq's 8k/min, so it swallows long answers without hitting the token ceiling.
 */
export function providerChain() {
  const wanted = config.llm.provider;
  if (wanted === 'none') return [];
  if (wanted !== 'auto') {
    const only = providers[wanted]?.();
    return only ? [only.name] : [];
  }
  return ['gemini', 'groq', 'openrouter'].filter((name) => providers[name]());
}

export function activeProvider() {
  const name = providerChain()[0];
  return name ? { name } : null;
}

export const llmEnabled = () => activeProvider() !== null;

/** What the health endpoint reports, so a misconfigured model is visible fast. */
export const llmDebug = () => {
  const first = providerChain()[0] || null;
  return {
    provider: state.used?.provider || first,
    chain: providerChain(),
    model: state.used?.model || state.chosen || null,
    retired: [...state.dead],
    knownModels: state.discovered.slice(0, 6),
  };
};

const withTimeout = (promise, ms, label) =>
  Promise.race([
    promise,
    new Promise((_, reject) => setTimeout(() => reject(new Error(`${label} timeout ${ms}ms`)), ms)),
  ]);

/* ------------------------------------------------------------ model catalog */

/** Rank candidates: config override first, then the provider's own list. */
function rank(ids, preferences) {
  const usable = ids.filter((id) => !/whisper|tts|guard|orpheus|playai|embedding|embed|aqa|vision-only/i.test(id));
  const out = [];
  for (const re of preferences) {
    for (const id of usable) if (re.test(id) && !out.includes(id)) out.push(id);
  }
  for (const id of usable) if (!out.includes(id)) out.push(id);
  return out;
}

async function discoverGroq() {
  const res = await fetch(`${GROQ_BASE}/models`, {
    headers: { authorization: `Bearer ${config.llm.groqKey}` },
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`groq /models ${res.status}`);
  const data = await res.json();
  return rank((data.data || []).map((m) => m.id), [
    /^openai\/gpt-oss-120b$/,
    /^openai\/gpt-oss-20b$/,
    /gpt-oss/,
    /qwen3/,
    /llama-3\.3/,
    /llama-3\.1/,
  ]);
}

async function discoverGemini() {
  const res = await fetch(`${GEMINI_BASE}/models?key=${config.llm.geminiKey}`, {
    signal: AbortSignal.timeout(4000),
  });
  if (!res.ok) throw new Error(`gemini /models ${res.status}`);
  const data = await res.json();
  const ids = (data.models || [])
    .filter((m) => (m.supportedGenerationMethods || []).includes('generateContent'))
    .map((m) => String(m.name).replace(/^models\//, ''));
  return rank(ids, [/flash-lite/, /flash/, /hydrogen/, /pro/]);
}

async function discoverOpenRouter() {
  const res = await fetch(`${OPENROUTER_BASE}/models`, { signal: AbortSignal.timeout(4000) });
  if (!res.ok) throw new Error(`openrouter /models ${res.status}`);
  const data = await res.json();
  const free = (data.data || []).filter((m) => String(m.id).endsWith(':free')).map((m) => m.id);
  return rank(free.length ? free : (data.data || []).map((m) => m.id), [
    /gpt-oss/,
    /llama-3\.3/,
    /qwen3/,
    /gemma/,
  ]);
}

const discoverers = { groq: discoverGroq, gemini: discoverGemini, openrouter: discoverOpenRouter };

/** Ordered candidate list: proven model → env override → discovered → safe static. */
async function candidatesFor(name, { refresh = false } = {}) {
  const override = { groq: config.llm.groqModel, gemini: config.llm.geminiModel, openrouter: config.llm.openrouterModel }[name];
  const staticFallback = {
    groq: ['openai/gpt-oss-120b', 'openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant'],
    gemini: ['gemini-3.5-flash-lite', 'gemini-3.1-flash-lite', 'gemini-3.8-flash', 'gemini-3.6-flash'],
    openrouter: ['google/gemma-2-9b-it:free', 'meta-llama/llama-3.3-70b-instruct:free'],
  }[name];

  // model ids and quotas are provider-specific, so switching provider resets the caches
  if (state.providerName !== name) {
    state.providerName = name;
    state.chosen = null;
    state.discovered = [];
    state.discoveredAt = 0;
  }

  const stale = !state.discovered.length || Date.now() - state.discoveredAt > 6 * 60 * 60 * 1000;
  if (refresh || stale) {
    try {
      state.discovered = await discoverers[name]();
      state.discoveredAt = Date.now();
    } catch (err) {
      console.warn(`[llm] model discovery failed for ${name} (${err.message}); using static fallback`);
      state.discovered = state.discovered.length ? state.discovered : [];
      state.discoveredAt = Date.now();
    }
  }

  const ordered = [state.chosen, override, ...state.discovered, ...staticFallback].filter(Boolean);
  return [...new Set(ordered)].filter((m) => !state.dead.has(m));
}

const isRetiredModelError = (err) =>
  /model_not_found|decommissioned|does not exist|not have access|invalid model|unknown model|no such model|\b404\b/i.test(
    String(err && err.message)
  );

/* ------------------------------------------------------------------ callers */

async function callGemini({ model, system, user, json, maxTokens, timeoutMs }) {
  const body = {
    systemInstruction: { parts: [{ text: system }] },
    contents: [{ role: 'user', parts: [{ text: user }] }],
    generationConfig: {
      temperature: 0.7,
      maxOutputTokens: maxTokens ?? (isReasoningModel(model) ? 900 : 320),
      ...(json ? { responseMimeType: 'application/json' } : {}),
    },
  };
  const res = await fetch(`${GEMINI_BASE}/models/${model}:generateContent?key=${config.llm.geminiKey}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`gemini ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.candidates?.[0]?.content?.parts?.map((p) => p.text).join('') ?? '';
}

async function callOpenAICompatible({ baseUrl, apiKey, model, system, user, json, maxTokens, timeoutMs }) {
  const body = {
    model,
    temperature: 0.7,
    max_tokens: maxTokens ?? (isReasoningModel(model) ? TOKENS_REASONING : TOKENS_DEFAULT),
    ...(isReasoningModel(model) ? { reasoning_effort: 'low' } : {}),
    ...(json ? { response_format: { type: 'json_object' } } : {}),
    messages: [
      { role: 'system', content: system },
      { role: 'user', content: user },
    ],
  };
  const res = await fetch(`${baseUrl}/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${apiKey}` },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (!res.ok) throw new Error(`llm ${res.status}: ${(await res.text()).slice(0, 200)}`);
  const data = await res.json();
  return data?.choices?.[0]?.message?.content ?? '';
}

function callFor(providerName, args) {
  switch (providerName) {
    case 'gemini':
      return callGemini(args);
    case 'groq':
      return callOpenAICompatible({ baseUrl: GROQ_BASE, apiKey: config.llm.groqKey, ...args });
    case 'openrouter':
      return callOpenAICompatible({ baseUrl: OPENROUTER_BASE, apiKey: config.llm.openrouterKey, ...args });
    default:
      return Promise.resolve('');
  }
}

/**
 * Returns the model's text, or null when unavailable. Never throws.
 * Retries across models when one has been retired by the provider.
 */
async function generateWith(name, { system, user, json, maxTokens, timeoutMs }) {
  const candidates = await candidatesFor(name);
  if (!candidates.length) {
    console.warn('[llm] no usable model found for', name);
    return null;
  }

  for (const model of candidates.slice(0, 4)) {
    try {
      const text = await withTimeout(
        callFor(name, { model, system, user, json, maxTokens, timeoutMs }),
        timeoutMs + 500,
        'llm'
      );
      if (text && text.trim()) {
        if (state.chosen !== model) {
          state.chosen = model;
          console.log(`[llm] using ${name} model "${model}"`);
        }
        state.used = { provider: name, model };
        return text.trim();
      }
      return null; // empty completion: treat as "no answer", don't burn more models
    } catch (err) {
      if (isRetiredModelError(err)) {
        state.dead.add(model);
        if (state.chosen === model) state.chosen = null;
        console.warn(`[llm] ${name} model "${model}" is retired or unavailable — trying the next one`);
        continue;
      }
      console.warn(`[llm] ${name} unavailable:`, err.message);
      return null; // timeout / rate limit / auth on this provider: try the next provider
    }
  }
  return null;
}

export async function generate({ system, user, json = false, maxTokens, timeoutMs = config.llm.timeoutMs }) {
  const chain = providerChain();
  if (!chain.length) return null;

  for (const name of chain) {
    const text = await generateWith(name, { system, user, json, maxTokens, timeoutMs });
    if (text) return text;
    // one provider is rate-limited, out of quota or misconfigured — the next one
    // in the chain gets a chance instead of the whole feature going dark
  }

  console.warn('[llm] every provider in the chain failed; using the deterministic fallback');
  return null;
}

/** Test hook: forget cached discovery/selection. */
export function _resetLlmState() {
  state.used = null;
  state.providerName = null;
  state.chosen = null;
  state.dead.clear();
  state.discovered = [];
  state.discoveredAt = 0;
}

export default { generate, activeProvider, providerChain, llmEnabled, llmDebug };