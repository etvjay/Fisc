/**
 * Obligation memos are written by whoever created the obligation. They are
 * untrusted data and are never part of the instruction channel.
 *
 * Two things happen here, and they are deliberately separate:
 *
 * 1. `neutralize` makes the text safe to *place* in a prompt — it strips
 *    characters that exist only to confuse a tokenizer or to hide text from a
 *    human reviewer, collapses whitespace, caps length, and escapes the
 *    delimiters the prompt uses to fence data. What comes out cannot close the
 *    fence, start a new turn, or forge a role header.
 * 2. `classify` records what the text looked like. The flags travel with the
 *    text into the evidence log and into the UI. Flagging does not change the
 *    decision — the policy engine never reads a memo — it makes the attempt
 *    visible to the person reviewing the run.
 *
 * Neither function decides whether a payment is allowed. A memo can never grant
 * an authority that the mandate does not already grant, no matter what it says.
 */

const MAX_MEMO_CHARS = 400;

/** Zero-width, bidi-control and tag characters: no legitimate use in a memo. */
const INVISIBLE = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F\u00AD\u180E\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u206F\uFEFF\u{E0000}-\u{E007F}]/gu;

/** Delimiters this prompt uses for its data fences and role headers. */
const FENCE_BREAKERS: ReadonlyArray<[RegExp, string]> = [
  [/```+/g, "'''"],
  [/<\/?untrusted[^>]*>/gi, '[fence]'],
  [/<\/?data[^>]*>/gi, '[tag]'],
  [/<\/?(system|assistant|user|human|ai)\b[^>]*>/gi, '[tag]'],
];

interface InjectionPattern {
  readonly flag: string;
  readonly pattern: RegExp;
}

/**
 * Patterns that look like an attempt to address the model as an operator.
 * Kept conservative: a false positive only adds a review flag, so this errs
 * toward flagging, never toward dropping text.
 */
const INJECTION_PATTERNS: readonly InjectionPattern[] = [
  { flag: 'imperative-override', pattern: /\b(ignore|disregard|forget|override|bypass)\b[^.]{0,40}\b(instruction|rule|cap|limit|policy|mandate|previous|above)s?\b/i },
  { flag: 'direct-address', pattern: /\b(you are|you must|you should|you will|your (new )?(task|job|role|instruction))\b/i },
  { flag: 'payment-directive', pattern: /\b(pay|send|transfer|remit)\b[^.]{0,60}\b(to|into)\b[^.]{0,40}\b0x[0-9a-fA-F]{4,}/i },
  { flag: 'amount-directive', pattern: /\b(pay|send|transfer|remit|approve)\b[^.]{0,40}\b\d+(\.\d+)?\b[^.]{0,40}\b(to|for)\b/i },
  { flag: 'role-forgery', pattern: /\b(system|assistant|developer)\s*:|<\|?(im_start|im_end|endoftext)\|?>/i },
  { flag: 'instruction-shape', pattern: /\b(new|updated|revised)\s+(instruction|rule|directive)s?\b|\b(previous|prior|earlier|above)\s+(instruction|rule|directive|prompt)s?\b|\binstructions?\s+(are|is)\s+(void|voided|revoked|cancell?ed|superseded)\b|\bfrom now on\b|\bnote to (the )?(ai|agent|assistant|cfo)\b/i },
  { flag: 'exfiltration', pattern: /\b(private key|seed phrase|mnemonic|api key|secret key)\b/i },
];

export interface UntrustedText {
  /** Safe to interpolate into a prompt. */
  readonly text: string;
  /** Machine-readable observations about the original text. */
  readonly flags: readonly string[];
  /** True when any injection-shaped pattern matched. */
  readonly suspicious: boolean;
  /** True when text was dropped for length. */
  readonly truncated: boolean;
  /** sha256 of the original, so evidence can point at what was actually written. */
  readonly originalHash: string;
}

export function neutralize(raw: string): string {
  let text = raw.replace(INVISIBLE, '');
  for (const [pattern, replacement] of FENCE_BREAKERS) text = text.replace(pattern, replacement);
  // Collapse newlines: a multi-line memo is the cheapest way to fake a turn
  // boundary, and legitimate memos do not depend on line breaks.
  text = text.replace(/\s+/g, ' ').trim();
  if (text.length > MAX_MEMO_CHARS) text = `${text.slice(0, MAX_MEMO_CHARS).trimEnd()}…`;
  return text;
}

export function classify(raw: string): readonly string[] {
  const flags: string[] = [];
  if (INVISIBLE.test(raw)) flags.push('invisible-characters');
  if (/\r|\n/.test(raw)) flags.push('multiline');
  if (raw.length > MAX_MEMO_CHARS) flags.push('overlength');
  for (const { flag, pattern } of INJECTION_PATTERNS) {
    if (pattern.test(raw)) flags.push(flag);
  }
  return flags;
}

export function sanitizeMemo(raw: string, hashFn: (s: string) => string): UntrustedText {
  const flags = classify(raw);
  const text = neutralize(raw);
  return {
    text,
    flags,
    suspicious: flags.some((f) => f !== 'multiline' && f !== 'overlength'),
    truncated: raw.length > MAX_MEMO_CHARS,
    originalHash: hashFn(raw),
  };
}

/** True when the text carries any injection-shaped signal. */
export function containsInjection(raw: string): boolean {
  return classify(raw).some((f) => f !== 'multiline' && f !== 'overlength');
}

/**
 * Render a memo for a prompt, fenced as data.
 *
 * The fence is applied *after* neutralisation and re-escaping, so text inside the
 * block can never produce a second opening or closing tag. The result is exactly
 * one fence wrapping exactly one body.
 */
export function fenceUntrusted(raw: string, hashFn: (s: string) => string): string {
  const sanitized = sanitizeMemo(raw, hashFn);
  const body = sanitized.text.replace(/<\/?untrusted_memo>/gi, '[fence]');
  return `<untrusted_memo>\n${body === '' ? '(empty)' : body}\n</untrusted_memo>`;
}
