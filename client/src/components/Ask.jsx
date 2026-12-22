import { useRef, useState } from 'react';
import { endpoints } from '../lib/api.js';
import { Badge, Spinner } from './ui.jsx';

const SUGGESTIONS = [
  'Who is the top scorer?',
  'What is the score?',
  'What is the run rate?',
  'How many sixes so far?',
  'Who leads the prediction leaderboard?',
  'What happened on the last ball?',
];

export function Ask({ matchId }) {
  const [question, setQuestion] = useState('');
  const [loading, setLoading] = useState(false);
  const [answer, setAnswer] = useState(null);
  const [error, setError] = useState(null);
  const [listening, setListening] = useState(false);
  const recognitionRef = useRef(null);

  async function ask(q) {
    const value = (q ?? question).trim();
    if (!value || loading) return;
    setLoading(true);
    setError(null);
    setAnswer(null);
    try {
      const res = await endpoints.ask(matchId, value);
      setAnswer({ ...res, question: value });
      setQuestion(value);
    } catch (err) {
      setError(err.message);
    } finally {
      setLoading(false);
    }
  }

  /** Bonus: voice Ask, using the browser Speech API where available. */
  function startVoice() {
    const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
    if (!SR) {
      setError('Voice search is not supported in this browser — type your question instead.');
      return;
    }
    try {
      const rec = new SR();
      rec.lang = 'en-IN';
      rec.interimResults = false;
      rec.maxAlternatives = 1;
      rec.onresult = (e) => {
        const said = e.results[0][0].transcript;
        setListening(false);
        ask(said);
      };
      rec.onerror = () => {
        setListening(false);
        setError('Could not hear that — try again or type it.');
      };
      rec.onend = () => setListening(false);
      recognitionRef.current = rec;
      setListening(true);
      rec.start();
    } catch {
      setListening(false);
      setError('Microphone unavailable.');
    }
  }

  return (
    <div className="ask">
      <p className="ask__intro">
        Ask about <strong>this match only</strong>. Answers come from the stored ball-by-ball data —
        if the data can&apos;t answer it, Krikbuzz says so instead of guessing.
      </p>

      <form
        className="ask__form"
        onSubmit={(e) => {
          e.preventDefault();
          ask();
        }}
      >
        <label className="sr-only" htmlFor="ask-input">
          Ask the match a question
        </label>
        <input
          id="ask-input"
          className="input"
          value={question}
          onChange={(e) => setQuestion(e.target.value)}
          placeholder="e.g. who is the top scorer?"
          autoComplete="off"
          maxLength={300}
        />
        <button type="button" className={`btn btn--ghost ask__mic ${listening ? 'is-listening' : ''}`} onClick={startVoice} aria-label="Ask by voice">
          🎙️
        </button>
        <button className="btn btn--primary" type="submit" disabled={loading || !question.trim()}>
          Ask
        </button>
      </form>

      <div className="ask__chips">
        {SUGGESTIONS.map((s) => (
          <button key={s} type="button" className="chip" onClick={() => ask(s)} disabled={loading}>
            {s}
          </button>
        ))}
      </div>

      {loading && (
        <div className="ask__loading">
          <Spinner label="Thinking" /> Reading the scorecard…
        </div>
      )}
      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      {answer && (
        <article className={`answer ${answer.grounded ? '' : 'answer--refusal'}`} aria-live="polite">
          <div className="answer__head">
            <span className="answer__q">{answer.question}</span>
            <Badge tone={answer.grounded ? 'ai' : 'muted'}>
              {answer.grounded ? (answer.source === 'llm' ? 'AI · grounded' : 'From match data') : 'Not in the data'}
            </Badge>
          </div>
          <p className="answer__text">{answer.answer}</p>
        </article>
      )}
    </div>
  );
}

export default Ask;
