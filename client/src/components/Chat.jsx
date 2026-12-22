import { useEffect, useRef, useState } from 'react';
import { endpoints } from '../lib/api.js';
import { EmptyState } from './ui.jsx';

const LIMIT = 400;

export function Chat({ matchId, chats, setChats, user, onLoginRequest, notice, setNotice }) {
  const [text, setText] = useState('');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState(null);
  const [cooldown, setCooldown] = useState(0);
  const listRef = useRef(null);

  useEffect(() => {
    const el = listRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [chats.length]);

  useEffect(() => {
    if (!cooldown) return undefined;
    const t = setTimeout(() => setCooldown((c) => Math.max(0, c - 1)), 1000);
    return () => clearTimeout(t);
  }, [cooldown]);

  async function send(e) {
    e.preventDefault();
    if (!user) return onLoginRequest();
    const value = text.trim();
    if (!value || sending) return;
    setSending(true);
    setError(null);
    try {
      const res = await endpoints.sendChat(matchId, value);
      setChats((prev) => (prev.some((c) => c.id === res.message.id) ? prev : [...prev, res.message]));
      setText('');
    } catch (err) {
      if (err.code === 'blocked_message') {
        setError(`Message blocked by AI moderation (${err.detail?.reason || 'abuse'}). Keep it friendly.`);
        setText('');
      } else if (err.code === 'rate_limited') {
        setCooldown(10);
        setError('Slow down — 5 messages per 10 seconds.');
      } else if (err.code === 'unauthorized') {
        setError('Please log in to chat.');
      } else {
        setError(err.message);
      }
    } finally {
      setSending(false);
    }
  }

  return (
    <div className="chat">
      <div className="chat__list" ref={listRef} role="log" aria-live="polite" aria-label="Fan chat messages">
        {chats.length === 0 ? (
          <EmptyState title="No messages yet" hint="Say hello — the whole ground can see it." />
        ) : (
          chats.map((m) => {
            const mine = user && m.userId === user.id;
            return (
              <div key={m.id} className={`chat__msg ${mine ? 'is-mine' : ''}`}>
                <span className="chat__author">{mine ? 'You' : m.name}</span>
                <p className="chat__text">{m.text}</p>
                <time className="chat__time" dateTime={m.at}>
                  {new Date(m.at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}
                </time>
              </div>
            );
          })
        )}
      </div>

      {error && (
        <p className="form-error" role="alert">
          {error}
        </p>
      )}

      <form className="chat__composer" onSubmit={send}>
        <label className="sr-only" htmlFor="chat-input">
          Message the match chat
        </label>
        <input
          id="chat-input"
          className="input"
          value={text}
          onChange={(e) => setText(e.target.value.slice(0, LIMIT))}
          placeholder={user ? 'Cheer, banter, predict…' : 'Log in to join the chat'}
          autoComplete="off"
          disabled={sending || cooldown > 0}
          aria-describedby="chat-help"
        />
        <button className="btn btn--primary" type="submit" disabled={sending || !text.trim() || cooldown > 0}>
          {cooldown > 0 ? `${cooldown}s` : sending ? 'Sending…' : 'Send'}
        </button>
      </form>
      <p id="chat-help" className="chat__help">
        {text.length}/{LIMIT} · 5 messages per 10s · AI moderation on
      </p>
    </div>
  );
}

export default Chat;
