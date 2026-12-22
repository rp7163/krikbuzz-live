// Shared presentational primitives — every async surface has a loading, empty
// and error state so the app never shows a blank screen.
export function Spinner({ label = 'Loading' }) {
  return (
    <span className="spinner" role="status" aria-label={label}>
      <span className="spinner__dot" />
      <span className="spinner__dot" />
      <span className="spinner__dot" />
    </span>
  );
}

export function Skeleton({ lines = 3, height = 14 }) {
  return (
    <div className="skeleton" aria-hidden="true">
      {Array.from({ length: lines }).map((_, i) => (
        <div key={i} className="skeleton__line" style={{ height, width: `${92 - i * 12}%` }} />
      ))}
    </div>
  );
}

export function EmptyState({ icon = '🏏', title, hint }) {
  return (
    <div className="state state--empty">
      <div className="state__icon" aria-hidden="true">{icon}</div>
      <p className="state__title">{title}</p>
      {hint && <p className="state__hint">{hint}</p>}
    </div>
  );
}

export function ErrorState({ title = 'Something went wrong', message, onRetry }) {
  return (
    <div className="state state--error" role="alert">
      <div className="state__icon" aria-hidden="true">⚠️</div>
      <p className="state__title">{title}</p>
      {message && <p className="state__hint">{message}</p>}
      {onRetry && (
        <button type="button" className="btn btn--ghost" onClick={onRetry}>
          Try again
        </button>
      )}
    </div>
  );
}

export function Badge({ children, tone = 'default' }) {
  return <span className={`badge badge--${tone}`}>{children}</span>;
}

export function Card({ title, action, children, className = '' }) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && (
        <header className="card__head">
          {title && <h2 className="card__title">{title}</h2>}
          {action}
        </header>
      )}
      {children}
    </section>
  );
}

export function ConnectionPill({ status }) {
  const map = {
    live: { text: 'LIVE', tone: 'live' },
    connecting: { text: 'Connecting', tone: 'muted' },
    reconnecting: { text: 'Reconnecting', tone: 'warn' },
    offline: { text: 'Offline', tone: 'error' },
  };
  const s = map[status] || map.connecting;
  return (
    <span className={`pill pill--${s.tone}`} role="status" aria-live="polite">
      <span className="pill__dot" aria-hidden="true" />
      {s.text}
    </span>
  );
}
