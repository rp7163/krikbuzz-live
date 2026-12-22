import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { clearSession, getUser } from './lib/api.js';
import { useMatchStream } from './lib/useMatchStream.js';
import { Auth } from './components/Auth.jsx';
import { Scoreboard } from './components/Scoreboard.jsx';
import { BallFeed } from './components/BallFeed.jsx';
import { Predict } from './components/Predict.jsx';
import { Chat } from './components/Chat.jsx';
import { Ask } from './components/Ask.jsx';
import { ConnectionPill } from './components/ui.jsx';

const MATCH_ID = 'demo';
const TABS = [
  { id: 'live', label: 'Live', icon: '🏏' },
  { id: 'predict', label: 'Predict', icon: '🎯' },
  { id: 'chat', label: 'Chat', icon: '💬' },
  { id: 'ask', label: 'Ask', icon: '🤖' },
];

export default function App() {
  const [user, setUser] = useState(() => getUser());
  const [authOpen, setAuthOpen] = useState(false);
  const [tab, setTab] = useState('live');
  const [notifyState, setNotifyState] = useState(
    typeof Notification !== 'undefined' ? Notification.permission : 'unsupported'
  );
  const tabRefs = useRef([]);

  const {
    status,
    balls,
    score,
    match,
    chats,
    setChats,
    notice,
    setNotice,
    summary,
    loadError,
    lastEvent,
  } = useMatchStream(MATCH_ID);

  const lastFive = useMemo(() => {
    const currentOver = balls.length ? balls[balls.length - 1].over : null;
    return balls.filter((b) => b.over === currentOver).slice(-6);
  }, [balls]);

  // "This over" must reflect live frames too, not just the last scorecard fetch.
  const liveScore = useMemo(() => {
    if (!score) return null;
    const currentOver = balls.length ? balls[balls.length - 1].over : null;
    const thisOverRuns = balls
      .filter((b) => b.over === currentOver)
      .reduce((sum, b) => sum + b.runs, 0);
    return { ...score, thisOverRuns: currentOver === null ? score.thisOverRuns : thisOverRuns };
  }, [score, balls]);

  // Bonus: notify on a wicket while the tab is in the background.
  const lastNotified = useRef(0);
  useEffect(() => {
    const latest = balls[balls.length - 1];
    if (!latest || !latest.wicket || latest.seq === lastNotified.current) return;
    lastNotified.current = latest.seq;
    if (typeof Notification === 'undefined' || Notification.permission !== 'granted') return;
    if (!document.hidden) return;
    try {
      new Notification('WICKET!', {
        body: `${latest.batter} is out (${latest.wicketType}) — ${latest.score.runs}/${latest.score.wickets} after ${latest.score.overs}`,
        icon: '/icon.svg',
        tag: 'krikbuzz-wicket',
      });
    } catch {
      /* notifications blocked */
    }
  }, [balls]);

  async function enableAlerts() {
    if (typeof Notification === 'undefined') return;
    const res = await Notification.requestPermission();
    setNotifyState(res);
    if (res === 'granted') setNotice({ tone: 'success', text: 'Wicket alerts on. They fire when the app is in the background.' });
  }

  const onKeyDown = useCallback(
    (e) => {
      const idx = TABS.findIndex((t) => t.id === tab);
      if (e.key === 'ArrowRight') {
        const next = TABS[(idx + 1) % TABS.length].id;
        setTab(next);
        tabRefs.current[TABS.findIndex((t) => t.id === next)]?.focus();
      } else if (e.key === 'ArrowLeft') {
        const prev = TABS[(idx - 1 + TABS.length) % TABS.length].id;
        setTab(prev);
        tabRefs.current[TABS.findIndex((t) => t.id === prev)]?.focus();
      }
    },
    [tab]
  );

  function logout() {
    clearSession();
    setUser(null);
    setNotice({ tone: 'info', text: 'Logged out.' });
  }

  return (
    <div className="app">
      <div className="topbar">
        <div className="brand">
          <span className="brand__mark" aria-hidden="true">K</span>
          <span className="brand__text">
            Krikbuzz<span className="brand__live">Live</span>
          </span>
        </div>
        <div className="topbar__actions">
          {notifyState === 'default' && (
            <button type="button" className="btn btn--chip" onClick={enableAlerts} title="Enable wicket alerts">
              🔔 Alerts
            </button>
          )}
          {user ? (
            <div className="user">
              <span className="user__name" title={user.email}>
                {user.name}
              </span>
              {user.role === 'admin' && <span className="badge badge--admin">admin</span>}
              <button type="button" className="btn btn--chip" onClick={logout}>
                Log out
              </button>
            </div>
          ) : (
            <button type="button" className="btn btn--chip" onClick={() => setAuthOpen(true)}>
              Log in
            </button>
          )}
        </div>
      </div>

      {status !== 'live' && (
        <div className={`banner banner--${status === 'offline' ? 'error' : 'warn'}`} role="status">
          {status === 'offline'
            ? 'You are offline — the scorecard is cached, live balls will resume when you reconnect.'
            : 'Reconnecting to the live feed…'}
          <ConnectionPill status={status} />
        </div>
      )}

      {loadError && (
        <div className="banner banner--error" role="alert">
          {loadError}
        </div>
      )}

      {notice && (
        <div className={`toast toast--${notice.tone || 'info'}`} role="status">
          {notice.text}
          <button type="button" className="toast__close" onClick={() => setNotice(null)} aria-label="Dismiss">
            ✕
          </button>
        </div>
      )}

      <main id="main" className="main">
        <Scoreboard match={match} score={liveScore} status={status} lastBalls={lastFive} />

        <nav className="tabs" role="tablist" aria-label="Match centre sections" onKeyDown={onKeyDown}>
          {TABS.map((t, i) => (
            <button
              key={t.id}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              type="button"
              role="tab"
              id={`tab-${t.id}`}
              aria-selected={tab === t.id}
              aria-controls={`panel-${t.id}`}
              tabIndex={tab === t.id ? 0 : -1}
              className={`tabs__btn ${tab === t.id ? 'is-active' : ''}`}
              onClick={() => setTab(t.id)}
            >
              <span aria-hidden="true">{t.icon}</span> {t.label}
            </button>
          ))}
        </nav>

        <div
          className="panel"
          role="tabpanel"
          id={`panel-${tab}`}
          aria-labelledby={`tab-${tab}`}
          tabIndex={-1}
        >
          {tab === 'live' && (
            <BallFeed
              balls={balls}
              loading={!balls.length && !loadError && status === 'connecting'}
              error={null}
              onRetry={() => window.location.reload()}
              summary={summary}
            />
          )}
          {tab === 'predict' && (
            <Predict
              matchId={MATCH_ID}
              user={user}
              onLoginRequest={() => setAuthOpen(true)}
              lastEvent={lastEvent}
              notify={setNotice}
            />
          )}
          {tab === 'chat' && (
            <Chat
              matchId={MATCH_ID}
              chats={chats}
              setChats={setChats}
              user={user}
              onLoginRequest={() => setAuthOpen(true)}
              notice={notice}
              setNotice={setNotice}
            />
          )}
          {tab === 'ask' && <Ask matchId={MATCH_ID} />}
        </div>

        <footer className="foot">
          <p>
            Always-live demo match · a new ball every ~2s · {balls.length} deliveries in view
          </p>
          <p className="foot__meta">
            Reconnect-safe: your last seen ball is stored, so a dropped signal replays every missed
            delivery in order.
          </p>
        </footer>
      </main>

      {authOpen && (
        <Auth
          onClose={() => setAuthOpen(false)}
          onDone={(u) => {
            setUser(u);
            setAuthOpen(false);
            setNotice({ tone: 'success', text: `Logged in as ${u.name}.` });
          }}
        />
      )}
    </div>
  );
}
