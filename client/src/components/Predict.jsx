import { useCallback, useEffect, useState } from 'react';
import { endpoints } from '../lib/api.js';
import { Badge, EmptyState, ErrorState, Skeleton } from './ui.jsx';

const BUCKETS = [
  { id: '0-5', label: '0–5 runs', hint: 'Tight over' },
  { id: '6-10', label: '6–10 runs', hint: 'Steady' },
  { id: '11+', label: '11+ runs', hint: 'Big over' },
];

export function Predict({ matchId, user, onLoginRequest, lastEvent, notify }) {
  const [data, setData] = useState(null);
  const [board, setBoard] = useState(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [submitting, setSubmitting] = useState(null);
  const [formError, setFormError] = useState(null);

  const load = useCallback(async () => {
    setError(null);
    try {
      const [pred, lb] = await Promise.all([endpoints.predictions(matchId), endpoints.leaderboard(matchId)]);
      setData(pred);
      setBoard(lb);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }, [matchId]);

  useEffect(() => {
    load();
  }, [load, lastEvent?.type, lastEvent?.over]);

  useEffect(() => {
    const t = setInterval(load, 8000); // keeps the open-over window honest
    return () => clearInterval(t);
  }, [load]);

  async function pick(bucket) {
    if (!user) return onLoginRequest();
    setFormError(null);
    setSubmitting(bucket);
    try {
      await endpoints.predict(matchId, { innings: data.innings, over: data.over, bucket });
      notify?.({ tone: 'success', text: `Locked in: ${bucket} runs in over ${data.over}.` });
      await load();
    } catch (err) {
      const map = {
        duplicate: 'You already predicted this over — one pick per over.',
        locked: 'That over has already started, so it is locked.',
        too_early: 'Predictions open for the next over only.',
        unauthorized: 'Please log in to predict.',
      };
      setFormError(map[err.code] || err.message);
    } finally {
      setSubmitting(null);
    }
  }

  if (loading) return <Skeleton lines={4} height={40} />;
  if (error) return <ErrorState message={error} onRetry={load} />;
  if (!data) return <EmptyState title="Predictions unavailable" hint="No live innings right now." />;

  const mine = data.prediction;
  const last = data.lastPrediction;
  const showLast = !mine && last && last.over !== data.over ? last : null;
  const locked = data.locked || Boolean(mine);

  return (
    <div className="predict">
      <div className="predict__head">
        <div>
          <p className="predict__eyebrow">Next over</p>
          <p className="predict__over">Over {data.over ?? '—'}</p>
        </div>
        <Badge tone={locked ? 'muted' : 'live'}>{locked ? 'Locked' : 'Open'}</Badge>
      </div>

      <p className="predict__prompt">
        How many runs will the batting side score in over {data.over}? 10 points for the exact
        bucket, 3 for the neighbouring one.
      </p>

      <div className="predict__buckets" role="group" aria-label="Choose a runs bucket">
        {BUCKETS.map((b) => {
          const chosen = mine?.bucket === b.id;
          return (
            <button
              key={b.id}
              type="button"
              className={`bucket ${chosen ? 'bucket--chosen' : ''}`}
              onClick={() => pick(b.id)}
              disabled={locked || Boolean(submitting)}
              aria-pressed={chosen}
              aria-label={`${b.label}, ${b.hint}`}
            >
              <span className="bucket__label">{b.label}</span>
              <span className="bucket__hint">{chosen ? 'Your pick' : b.hint}</span>
              {submitting === b.id && <span className="bucket__spinner" aria-hidden="true" />}
            </button>
          );
        })}
      </div>

      {formError && (
        <p className="form-error" role="alert">
          {formError}
        </p>
      )}
      {!user && <p className="predict__hint">Log in to lock a prediction and join the leaderboard.</p>}
      {(mine || showLast) && (
        <p className="predict__mine">
          Your over {(mine || showLast).over} pick: <strong>{(mine || showLast).bucket}</strong>{' '}
          {(mine || showLast).points === null
            ? mine
              ? '· scoring after the over'
              : '· locked in, scoring after that over'
            : `· +${(mine || showLast).points} points`}
        </p>
      )}
      {!mine && !locked && user && <p className="predict__hint">Pick before the first ball of the over.</p>}

      <div className="leaderboard">
        <h3 className="leaderboard__title">Leaderboard</h3>
        {!board?.leaderboard?.length ? (
          <EmptyState title="Nobody on the board yet" hint="First correct prediction takes the top spot." />
        ) : (
          <ol className="leaderboard__list">
            {board.leaderboard.slice(0, 10).map((row) => (
              <li
                key={row.userId}
                className={`leaderboard__row ${user && row.userId === user.id ? 'is-me' : ''}`}
              >
                <span className="leaderboard__rank">{row.rank}</span>
                <span className="leaderboard__name">
                  {row.name}
                  {user && row.userId === user.id ? ' (you)' : ''}
                </span>
                <span className="leaderboard__meta">
                  {row.exact}×10 · {row.near}×3
                </span>
                <span className="leaderboard__points">{row.points}</span>
              </li>
            ))}
          </ol>
        )}
      </div>
    </div>
  );
}

export default Predict;
