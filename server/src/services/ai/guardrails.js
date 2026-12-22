// Guardrails shared by commentary, Ask-the-match and innings summaries.
// The rule is simple and testable: a generated answer may only contain numbers
// that exist in the facts we handed the model. Anything else is rejected and
// replaced by a deterministic, data-derived answer.

/** Collect every numeric leaf of a facts object, as both number and string. */
export function allowedNumbers(facts, acc = { numbers: new Set(), strings: new Set() }) {
  if (facts === null || facts === undefined) return acc;
  if (Array.isArray(facts)) {
    for (const v of facts) allowedNumbers(v, acc);
    return acc;
  }
  if (typeof facts === 'object') {
    for (const v of Object.values(facts)) allowedNumbers(v, acc);
    return acc;
  }
  if (typeof facts === 'number' && Number.isFinite(facts)) {
    acc.numbers.add(facts);
    acc.strings.add(String(facts));
    return acc;
  }
  if (typeof facts === 'string') {
    for (const tok of facts.match(/\d+(?:\.\d+)?/g) || []) acc.strings.add(tok);
  }
  return acc;
}

export function extractNumbers(text) {
  return text.match(/\d+(?:\.\d+)?/g) || [];
}

/**
 * True when every number in `text` is present in the supplied facts.
 * This is what stops "Root scored 87" when Root actually scored 41.
 */
export function isGrounded(text, facts) {
  if (!text) return false;
  const { numbers, strings } = allowedNumbers(facts);
  for (const tok of extractNumbers(text)) {
    if (strings.has(tok)) continue;
    const asNumber = Number(tok);
    if (Number.isFinite(asNumber) && numbers.has(asNumber)) continue;
    // "12.40" vs facts 12.4 / "20.0" vs 20 are the same quantity
    if (Number.isFinite(asNumber) && numbers.has(Number(asNumber.toFixed(2)))) continue;
    return false;
  }
  return true;
}

/** Strip markdown/preamble the model likes to add. Keeps output one-liner-ish. */
export function cleanLine(text) {
  return String(text || '')
    .replace(/^```[a-z]*\s*|```$/g, '')
    .replace(/^["'\s]+|["'\s]+$/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Reject answers that leak prompt text or break character. */
export function looksLikeRefusalOrLeak(text) {
  const t = String(text || '').toLowerCase();
  return (
    !t ||
    t.includes('as an ai') ||
    t.includes('language model') ||
    t.includes('system prompt') ||
    t.includes('facts:') ||
    t.includes('json')
  );
}
