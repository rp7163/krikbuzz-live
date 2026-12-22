import { Badge, EmptyState, ErrorState, Skeleton } from './ui.jsx';

const label = (b) => `${b.over}.${b.ball}`;

function BallRow({ ball, isLatest }) {
  const tone = ball.wicket ? 'wicket' : ball.runsBat === 6 ? 'six' : ball.runsBat === 4 ? 'four' : 'runs';
  return (
    <li className={`ball ball--${tone} ${isLatest ? 'ball--new' : ''}`}>
      <div className={`ball__runs ball__runs--${tone}`} aria-label={`${ball.runs} run${ball.runs === 1 ? '' : 's'}`}>
        {ball.wicket ? 'W' : ball.extraType ? (ball.extraType === 'wide' ? 'wd' : 'nb') : ball.runs}
      </div>
      <div className="ball__body">
        <div className="ball__meta">
          <span className="ball__over">{label(ball)}</span>
          <span className="ball__players">
            {ball.batter} <span aria-hidden="true">·</span> <span className="ball__bowler">{ball.bowler}</span>
          </span>
          <span className="ball__score">
            {ball.score.runs}/{ball.score.wickets}
          </span>
        </div>
        {ball.commentary ? (
          <p className="ball__commentary">
            {ball.commentary}{' '}
            {ball.commentarySource === 'ai' ? (
              <Badge tone="ai">AI</Badge>
            ) : null}
          </p>
        ) : (
          <p className="ball__commentary ball__commentary--muted">Commentary coming up…</p>
        )}
        {ball.wicket && ball.wicketType && (
          <span className="ball__wicket-type">OUT — {ball.wicketType}</span>
        )}
      </div>
    </li>
  );
}

export function BallFeed({ balls, loading, error, onRetry, summary }) {
  if (loading) return <Skeleton lines={6} height={52} />;
  if (error) return <ErrorState message={error} onRetry={onRetry} />;
  if (!balls.length) {
    return (
      <EmptyState
        title="No deliveries yet"
        hint="The first ball of the demo match lands in a moment. This feed updates itself."
      />
    );
  }
  const newestFirst = [...balls].reverse();
  return (
    <div className="feed">
      {summary?.summary && (
        <article className="summary">
          <div className="summary__head">
            <Badge tone="ai">AI innings summary</Badge>
          </div>
          <p className="summary__text">{summary.summary}</p>
          {summary.highlights?.length > 0 && (
            <ul className="summary__list">
              {summary.highlights.map((h, i) => (
                <li key={i}>{h}</li>
              ))}
            </ul>
          )}
        </article>
      )}
      <ol className="feed__list" aria-label="Ball-by-ball feed, newest first">
        {newestFirst.map((ball, i) => (
          <BallRow key={ball.seq} ball={ball} isLatest={i === 0} />
        ))}
      </ol>
    </div>
  );
}

export default BallFeed;
