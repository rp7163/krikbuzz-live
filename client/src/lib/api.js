// Tiny fetch wrapper: bearer token, JSON, typed errors the UI can render.
const TOKEN_KEY = 'krikbuzz.token';
const USER_KEY = 'krikbuzz.user';

export const getToken = () => {
  try {
    return localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
};

export const getUser = () => {
  try {
    return JSON.parse(localStorage.getItem(USER_KEY) || 'null');
  } catch {
    return null;
  }
};

export function setSession(token, user) {
  try {
    if (token) localStorage.setItem(TOKEN_KEY, token);
    if (user) localStorage.setItem(USER_KEY, JSON.stringify(user));
  } catch {
    /* private mode: session lives in memory only */
  }
}

export function clearSession() {
  try {
    localStorage.removeItem(TOKEN_KEY);
    localStorage.removeItem(USER_KEY);
  } catch {
    /* ignore */
  }
}

export class ApiError extends Error {
  constructor(message, { status, code, detail } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.detail = detail;
  }
}

export async function api(path, { method = 'GET', body, signal } = {}) {
  const headers = {};
  const token = getToken();
  if (token) headers.authorization = `Bearer ${token}`;
  if (body) headers['content-type'] = 'application/json';

  let res;
  try {
    res = await fetch(path, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
      signal,
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Network error — check your connection', { status: 0, code: 'network' });
  }

  const data = await res.json().catch(() => null);
  if (!res.ok) {
    throw new ApiError(data?.message || data?.error || `Request failed (${res.status})`, {
      status: res.status,
      code: data?.error,
      detail: data,
    });
  }
  return data;
}

export const endpoints = {
  matches: () => api('/api/matches'),
  scorecard: (id) => api(`/api/matches/${id}/scorecard`),
  balls: (id, since) => api(`/api/matches/${id}/balls?since=${since}`),
  signup: (body) => api('/api/auth/signup', { method: 'POST', body }),
  login: (body) => api('/api/auth/login', { method: 'POST', body }),
  predictions: (id) => api(`/api/matches/${id}/predictions`),
  predict: (id, body) => api(`/api/matches/${id}/predictions`, { method: 'POST', body }),
  leaderboard: (id) => api(`/api/matches/${id}/leaderboard`),
  chat: (id) => api(`/api/matches/${id}/chat`),
  sendChat: (id, text) => api(`/api/matches/${id}/chat`, { method: 'POST', body: { text } }),
  ask: (id, question) => api(`/api/matches/${id}/ask`, { method: 'POST', body: { question } }),
  summary: (id) => api(`/api/matches/${id}/summary`),
  simulate: (id) => api(`/api/matches/${id}/simulate`, { method: 'POST' }),
};
