import { useState } from 'react';
import { endpoints, setSession } from '../lib/api.js';

/** Login / signup in one sheet. Errors are rendered inline with role="alert". */
export function Auth({ onDone, onClose, initialMode = 'login' }) {
  const [mode, setMode] = useState(initialMode);
  const [form, setForm] = useState({ email: '', password: '', name: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(null);

  const set = (key) => (e) => setForm((f) => ({ ...f, [key]: e.target.value }));

  async function submit(e) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res =
        mode === 'login'
          ? await endpoints.login({ email: form.email, password: form.password })
          : await endpoints.signup({ email: form.email, password: form.password, name: form.name });
      setSession(res.token, res.user);
      onDone(res.user);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="sheet" role="dialog" aria-modal="true" aria-labelledby="auth-title">
      <div className="sheet__panel">
        <div className="sheet__head">
          <h2 id="auth-title">{mode === 'login' ? 'Welcome back' : 'Join the stand'}</h2>
          {onClose && (
            <button type="button" className="btn btn--icon" onClick={onClose} aria-label="Close">
              ✕
            </button>
          )}
        </div>

        <div className="segmented" role="tablist" aria-label="Authentication mode">
          {['login', 'signup'].map((m) => (
            <button
              key={m}
              type="button"
              role="tab"
              aria-selected={mode === m}
              className={`segmented__btn ${mode === m ? 'is-active' : ''}`}
              onClick={() => {
                setMode(m);
                setError(null);
              }}
            >
              {m === 'login' ? 'Log in' : 'Sign up'}
            </button>
          ))}
        </div>

        <form className="form" onSubmit={submit}>
          {mode === 'signup' && (
            <label className="field">
              <span>Name</span>
              <input
                className="input"
                value={form.name}
                onChange={set('name')}
                autoComplete="name"
                required
                minLength={2}
              />
            </label>
          )}
          <label className="field">
            <span>Email</span>
            <input
              className="input"
              type="email"
              value={form.email}
              onChange={set('email')}
              autoComplete="email"
              required
              inputMode="email"
            />
          </label>
          <label className="field">
            <span>Password</span>
            <input
              className="input"
              type="password"
              value={form.password}
              onChange={set('password')}
              autoComplete={mode === 'login' ? 'current-password' : 'new-password'}
              required
              minLength={8}
              aria-describedby="pw-help"
            />
            <small id="pw-help" className="field__hint">
              At least 8 characters.
            </small>
          </label>

          {error && (
            <p className="form-error" role="alert">
              {error}
            </p>
          )}

          <button className="btn btn--primary btn--block" type="submit" disabled={busy}>
            {busy ? 'Please wait…' : mode === 'login' ? 'Log in' : 'Create account'}
          </button>
        </form>

        <p className="sheet__note">
          Demo admin: <code>admin@krikbuzz.test</code> / <code>krikbuzz-admin</code>
        </p>
      </div>
    </div>
  );
}

export default Auth;
