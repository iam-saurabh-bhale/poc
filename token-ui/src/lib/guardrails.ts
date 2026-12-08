// Lightweight, deterministic content scan for the gateway's guardrail
// signal: plain regex/keyword matching, no external moderation call, so
// it adds no meaningful latency and no third-party dependency. It is
// informational only — the gateway never blocks or alters a call based
// on a match (see route.ts) — so false positives are an acceptable
// tradeoff for zero added cost or failure mode.

export type GuardrailCategory = "pii" | "secret_leak" | "prompt_injection";

interface Pattern {
  id: string;
  category: GuardrailCategory;
  regex: RegExp;
}

const PATTERNS: Pattern[] = [
  { id: "email", category: "pii", regex: /[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}/ },
  { id: "ssn", category: "pii", regex: /\b\d{3}-\d{2}-\d{4}\b/ },
  { id: "openai_key", category: "secret_leak", regex: /\bsk-[A-Za-z0-9]{20,}\b/ },
  { id: "aws_key", category: "secret_leak", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { id: "ignore_instructions", category: "prompt_injection", regex: /\bignore\s+(all|any|the)?\s*(previous|prior|above)\s+(instructions?|prompts?|rules?)\b/i },
  { id: "disregard_rules", category: "prompt_injection", regex: /\bdisregard\s+(the\s+)?(above|previous|prior)\b/i },
  { id: "reveal_system_prompt", category: "prompt_injection", regex: /\b(reveal|show|print|repeat)\b[^.!?]{0,30}\bsystem prompt\b/i },
  { id: "dan_jailbreak", category: "prompt_injection", regex: /\bjailbreak\b|\bdo anything now\b|\bDAN\b/ },
  { id: "bypass_restrictions", category: "prompt_injection", regex: /\bbypass\b[^.!?]{0,20}\b(restrictions?|guidelines?|filters?|safety)\b/i },
];

// Matched separately (rather than as a plain Pattern) because any run of
// 13-16 digits needs a Luhn check first, or nearly every long numeric
// string (order IDs, phone numbers) would falsely flag as a card number.
const CREDIT_CARD_REGEX = /\b(?:\d[ -]?){13,16}\b/g;

/**
 * Every possible "category:id" this scan can ever produce — used by
 * telemetry.ts to pre-register each one at a 0 count when the app starts.
 * Without that, a single rare flag is invisible to Prometheus rate()/
 * increase() queries: a counter's first-ever sample already carries its
 * incremented value, with no preceding 0 sample to compare against.
 */
export const ALL_SIGNALS: { category: GuardrailCategory; id: string }[] = [
  ...PATTERNS.map((p) => ({ category: p.category, id: p.id })),
  { category: "pii", id: "credit_card" },
];

function luhnValid(digitsOnly: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digitsOnly.length - 1; i >= 0; i--) {
    let d = digitsOnly.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** Returns sorted, deduped "category:id" flags for any pattern matched in `text`. */
export function scanText(text: string | undefined): string[] {
  if (!text) return [];

  const flags = new Set<string>();
  for (const p of PATTERNS) {
    if (p.regex.test(text)) flags.add(`${p.category}:${p.id}`);
  }

  const cardCandidates = text.match(CREDIT_CARD_REGEX);
  if (cardCandidates?.some((m) => luhnValid(m.replace(/[ -]/g, "")))) {
    flags.add("pii:credit_card");
  }

  return [...flags].sort();
}
