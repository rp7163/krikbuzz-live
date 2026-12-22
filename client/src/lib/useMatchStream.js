import { useCallback, useEffect, useRef, useState } from 'react';
import { endpoints } from './api.js';

const CAP = 150; // keep the DOM light on a long-running match
const LS_KEY = (id) => `krikbuzz.lastSeq.${id}`;

const readSeq = (id) => {
  try {
    return Number(localStorage.getItem(LS_KEY(id))) || 0;
  } catch {
    return 0;
  }
};
const writeSeq = (id, seq) => {
  try {
    localStorage.setItem(LS_KEY(id), String(seq));
  } catch {
    /* ignore */
  }
};

const wsUrl = (matchId, since) => {
  const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
  return `${proto}//${window.location.host}/ws?matchId=${encodeURIComponent(matchId)}&since=${since}`;
};

/**
 * One hook owns the live connection:
 *  - cold start: scorecard + a window of recent balls, then connect at lastSeq
 *  - live: every "ball" frame is appended, de-duplicated by seq
 *  - reconnect: exponential backoff, and the socket is opened at the last seq we
 *    rendered, so the server replays exactly the balls we missed
 */
export function useMatchStream(matchId = 'demo') {
  const [status, setStatus] = useState('connecting'); // connecting | live | reconnecting | offline
  const [balls, setBalls] = useState([]);
  const [score, setScore] = useState(null);
  const [match, setMatch] = useState(null);
  const [chats, setChats] = useState([]);
  const [notice, setNotice] = useState(null);
  const [summary, setSummary] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [lastEvent, setLastEvent] = useState(null);
  const [replayed, setReplayed] = useState(0);

  const seqRef = useRef(0);
  const wsRef = useRef(null);
  const retryRef = useRef(0);
  const closedRef = useRef(false);
  const timersRef = useRef({ reconnect: null, ping: null });

  const applyBall = useCallback(
    (ball) => {
      if (!ball || typeof ball.seq !== 'number') return;
      if (ball.seq <= seqRef.current && !ball.replay) return; // duplicate live frame
      seqRef.current = Math.max(seqRef.current, ball.seq);
      writeSeq(matchId, seqRef.current);
      setBalls((prev) => {
        if (prev.some((b) => b.seq === ball.seq)) return prev;
        const next = [...prev, ball];
        return next.length > CAP ? next.slice(next.length - CAP) : next;
      });
      if (ball.score) setScore({ ...ball.score, innings: ball.innings });
    },
    [matchId]
  );

  const loadInitial = useCallback(async () => {
    setLoadError(null);
    try {
      const [card, list] = await Promise.all([
        endpoints.scorecard(matchId),
        endpoints.matches(),
      ]);
      setScore(card.score);
      const m = (list.matches || []).find((x) => x.id === matchId) || null;
      setMatch(m);
      // seed a short history window; the socket handles everything after it
      const from = Math.max(0, (card.lastSeq || 0) - 40);
      const history = await endpoints.balls(matchId, from);
      const restored = readSeq(matchId);
      const startSeq = Math.max(restored, card.lastSeq || 0);
      seqRef.current = startSeq;
      setBalls((history.balls || []).slice(-CAP));
      return startSeq;
    } catch (err) {
      setLoadError(err.message || 'Could not load the match');
      return readSeq(matchId);
    }
  }, [matchId]);

  const refreshScorecard = useCallback(async () => {
    try {
      const card = await endpoints.scorecard(matchId);
      setScore(card.score);
    } catch {
      /* non fatal */
    }
  }, [matchId]);

  const refreshExtras = useCallback(async () => {
    try {
      const [chat, sum] = await Promise.all([endpoints.chat(matchId), endpoints.summary(matchId)]);
      setChats((prev) => (prev.length ? prev : chat.messages || []));
      if (sum?.summary) setSummary(sum);
    } catch {
      /* non fatal */
    }
  }, [matchId]);

  const connect = useCallback(
    (since) => {
      if (closedRef.current) return;
      setStatus(retryRef.current === 0 ? 'connecting' : 'reconnecting');
      let ws;
      try {
        ws = new WebSocket(wsUrl(matchId, since));
      } catch {
        scheduleReconnect();
        return;
      }
      wsRef.current = ws;

      ws.onopen = () => {
        retryRef.current = 0;
        setStatus('live');
        clearInterval(timersRef.current.ping);
        timersRef.current.ping = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: 'ping' }));
        }, 25_000);
      };

      ws.onmessage = (evt) => {
        let msg;
        try {
          msg = JSON.parse(evt.data);
        } catch {
          return;
        }
        switch (msg.type) {
          case 'ball':
            applyBall(msg);
            break;
          case 'commentary':
            setBalls((prev) =>
              prev.map((b) => (b.seq === msg.seq ? { ...b, commentary: msg.text, commentarySource: msg.source } : b))
            );
            break;
          case 'chat':
            setChats((prev) => (prev.some((c) => c.id === msg.message.id) ? prev : [...prev, msg.message].slice(-100)));
            break;
          case 'replay_complete':
            setReplayed(msg.count || 0);
            if (msg.count) {
              setNotice({ tone: 'info', text: `Back online — caught you up on ${msg.count} missed ball${msg.count > 1 ? 's' : ''}.` });
            }
            break;
          case 'over_complete':
            setLastEvent({ type: 'over_complete', ...msg });
            refreshScorecard();
            break;
          case 'innings_complete':
            setLastEvent({ type: 'innings_complete', ...msg });
            setNotice({ tone: 'info', text: `Innings ${msg.innings} complete — ${msg.runs}/${msg.wickets} in ${msg.overs} overs.` });
            refreshScorecard();
            break;
          case 'innings_summary':
            setSummary({ summary: msg.summary, highlights: msg.highlights });
            break;
          case 'innings_start':
          case 'match_start':
            setLastEvent({ type: msg.type, ...msg });
            seqRef.current = 0;
            setBalls([]);
            refreshScorecard();
            break;
          default:
            break;
        }
      };

      ws.onclose = () => {
        clearInterval(timersRef.current.ping);
        if (closedRef.current) return;
        setStatus(navigator.onLine === false ? 'offline' : 'reconnecting');
        scheduleReconnect();
      };
      ws.onerror = () => {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
      };

      function scheduleReconnect() {
        if (closedRef.current) return;
        retryRef.current = Math.min(retryRef.current + 1, 5);
        const delay = [500, 800, 1500, 2500, 4000][retryRef.current - 1] || 4000;
        clearTimeout(timersRef.current.reconnect);
        timersRef.current.reconnect = setTimeout(() => connect(seqRef.current), delay);
      }
    },
    [applyBall, matchId, refreshScorecard]
  );

  useEffect(() => {
    closedRef.current = false;
    let cancelled = false;
    (async () => {
      const startSeq = await loadInitial();
      if (cancelled) return;
      connect(startSeq);
      refreshExtras();
    })();
    return () => {
      cancelled = true;
      closedRef.current = true;
      clearTimeout(timersRef.current.reconnect);
      clearInterval(timersRef.current.ping);
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
    };
  }, [connect, loadInitial, refreshExtras]);

  // Reconnect immediately when the phone comes back on the network.
  useEffect(() => {
    const onOnline = () => {
      retryRef.current = 0;
      try {
        wsRef.current?.close();
      } catch {
        /* ignore */
      }
    };
    const onOffline = () => setStatus('offline');
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  useEffect(() => {
    if (!notice) return undefined;
    const t = setTimeout(() => setNotice(null), 8000);
    return () => clearTimeout(t);
  }, [notice]);

  return {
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
    replayed,
    lastSeq: seqRef,
    reload: () => window.location.reload(),
  };
}

export default useMatchStream;
