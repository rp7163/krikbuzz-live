// M5: AI moderation. Two layers so abuse is always blocked, even with no LLM key:
//   1. deterministic: slur/abuse lexicon, spam, link & shouting detection (instant)
//   2. model: short-timeout toxicity classifier for the cases a wordlist misses
// If the model is unavailable we fail *open* on layer 2 (chat keeps working),
// because layer 1 already caught the unambiguous abuse.
import { generate, llmEnabled } from './provider.js';

const ABUSE = [
  'fuck', 'fucking', 'fck', 'bitch', 'bastard', 'asshole', 'arsehole', 'dickhead',
  'motherfucker', 'cunt', 'slut', 'whore', 'retard', 'retarded', 'idiot', 'moron',
  'scum', 'trash', 'garbage human', 'kill yourself', 'kys', 'chutiya', 'chutiye',
  'madarchod', 'bhenchod', 'behenchod', 'bhosdike', 'harami', 'kamina', 'kutta',
  'saala kutta', 'randi', 'gandu', 'suar',
];
const TARGETS = ['you', 'u', 'your', 'ur', 'fan', 'fans', 'team', 'player', 'op', 'admin', 'mod'];

const norm = (t) =>
  String(t || '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s@]/gu, '')
    .replace(/\s+/g, ' ')
    .trim();

function containsAbuse(text) {
  const n = ` ${norm(text)} `;
  for (const w of ABUSE) {
    if (n.includes(` ${w} `) || n.includes(` ${w}s `)) return w;
    // leetspeak-lite: "f*ck" and "f.u.c.k" already normalised to "fck"
    if (w.length > 5 && n.includes(w)) return w;
  }
  return null;
}

export function localModerate(text) {
  const raw = String(text || '');
  const n = norm(raw);

  const abuse = containsAbuse(raw);
  if (abuse) return { blocked: true, reason: 'abuse', detail: `blocked term: ${abuse}`, source: 'rules' };

  if (/(https?:\/\/|www\.|\.com\b|\.in\b|t\.me\/|wa\.me\/)/i.test(raw)) {
    return { blocked: true, reason: 'spam', detail: 'links are not allowed in match chat', source: 'rules' };
  }
  if (raw.length > 400) {
    return { blocked: true, reason: 'length', detail: 'message too long', source: 'rules' };
  }
  // SHOUTING: mostly caps and long enough to be intentional
  const letters = raw.replace(/[^A-Za-z]/g, '');
  if (letters.length >= 12 && letters.replace(/[^A-Z]/g, '').length / letters.length > 0.9) {
    return { blocked: true, reason: 'shouting', detail: 'please do not shout', source: 'rules' };
  }
  // repeated-character spam: "aaaaaaaa", "!!!!!!!!"
  if (/(.)\1{7,}/.test(raw)) {
    return { blocked: true, reason: 'spam', detail: 'repeated characters', source: 'rules' };
  }
  // targeted insult pattern: abusive adjective + a person
  const withTarget = TARGETS.some((t) => n.includes(` ${t} `));
  if (withTarget && /\b(stupid|dumb|useless|worthless|pathetic|clown|fraud)\b/.test(n)) {
    return { blocked: true, reason: 'abuse', detail: 'personal attack', source: 'rules' };
  }
  return { blocked: false };
}

const SYSTEM = `You are a cricket-chat moderator. Classify the message.
Return strict JSON: {"toxic": true|false, "reason":"abuse|spam|hate|none"}.
Toxic = harassment, hate, threats, sexual content, or spam links. Banter and
criticism of players' cricket are NOT toxic.`;

/** Layer 2. Never throws, never blocks longer than the timeout. */
export async function moderate(text) {
  const local = localModerate(text);
  if (local.blocked) return local;
  if (!llmEnabled()) return { blocked: false, source: 'rules' };

  const raw = await generate({
    system: SYSTEM,
    user: JSON.stringify({ message: String(text).slice(0, 400) }),
    json: true,
    timeoutMs: 1200,
  });
  if (!raw) return { blocked: false, source: 'rules' }; // fail open, keep chat alive
  try {
    const parsed = JSON.parse(raw.match(/\{[\s\S]*\}/)?.[0] ?? raw);
    if (parsed.toxic === true) {
      return { blocked: true, reason: parsed.reason || 'abuse', detail: 'flagged by AI moderation', source: 'llm' };
    }
  } catch {
    /* ignore malformed model output */
  }
  return { blocked: false, source: 'llm' };
}

export default { moderate, localModerate };
