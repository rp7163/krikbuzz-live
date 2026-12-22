import { ConnectionPill, Skeleton } from './ui.jsx';

/** The one thing every fan looks at: score, overs (legal balls), run rate. */
export function Scoreboard({ match, score, status, lastBalls = [] }) {
  const teamA = match?.teamA || 'Gujarat Titans';
  const teamB = match?.teamB || 'Rajasthan Royals';
  const battingTeam = score?.battingTeam || teamA;
  const bowlingTeam = score?.bowlingTeam || teamB;

  return (
    <header className="scoreboard">
      <div className="scoreboard__top">
        <div className="scoreboard__teams">
          <span className="scoreboard__team">{battingTeam}</span>
          <span className="scoreboard__vs">vs</span>
          <span className="scoreboard__team scoreboard__team--muted">{bowlingTeam}</span>
        </div>
        <ConnectionPill status={status} />
      </div>

      {score ? (
        <>
          <div className="scoreboard__main" aria-live="polite" aria-atomic="true">
            <span className="scoreboard__runs">{score.runs}</span>
            <span className="scoreboard__wickets">/{score.wickets}</span>
            <span className="scoreboard__overs">
              <span className="scoreboard__overs-label">Overs</span>
              {score.overs}
            </span>
          </div>
          <dl className="scoreboard__stats">
            <div>
              <dt>Run rate</dt>
              <dd>{score.runRate.toFixed(2)}</dd>
            </div>
            <div>
              <dt>Innings</dt>
              <dd>{score.innings === 1 ? '1st' : '2nd'}</dd>
            </div>
            <div>
              <dt>This over</dt>
              <dd>{score.thisOverRuns ?? 0}</dd>
            </div>
            <div>
              <dt>Balls</dt>
              <dd>{score.legalBalls ?? 0}/120</dd>
            </div>
          </dl>
          <div className="this-over" aria-label="Recent deliveries">
            {lastBalls.length === 0 && <span className="this-over__empty">Waiting for the first ball…</span>}
            {lastBalls.map((b) => (
              <span
                key={b.seq}
                className={`this-over__chip ${
                  b.wicket ? 'is-wicket' : b.runsBat === 6 ? 'is-six' : b.runsBat === 4 ? 'is-four' : ''
                }`}
                title={`${b.batter} vs ${b.bowler}: ${b.runs} run(s)${b.wicket ? ', wicket' : ''}`}
              >
                {b.wicket ? 'W' : b.extraType ? (b.extraType === 'wide' ? 'wd' : 'nb') : b.runsBat}
              </span>
            ))}
          </div>
        </>
      ) : (
        <Skeleton lines={3} height={20} />
      )}
    </header>
  );
}

export default Scoreboard;
