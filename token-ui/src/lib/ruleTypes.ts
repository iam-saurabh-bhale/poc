// Pure data, no server-only imports — shared by the rules engine
// (src/lib/rules.ts) and the Alerts page's rule-builder form, so the
// field shapes and defaults never drift between the two.

export type RuleType =
  | "token_consumption"
  | "daily_token_limit"
  | "api_cost"
  | "input_token_spike"
  | "output_token_spike"
  | "rate_limit_429"
  | "context_window"
  | "model_usage_anomaly"
  | "budget_forecast"
  | "agent_loop";

export interface RuleFieldDef {
  key: string;
  label: string;
  default: number;
  suffix?: string;
}

export interface RuleTypeDef {
  type: RuleType;
  label: string;
  example: string;
  fields: RuleFieldDef[];
}

const SPIKE_FIELDS: RuleFieldDef[] = [
  { key: "spikePercent", label: "Spike threshold", default: 100, suffix: "%" },
  { key: "recentMinutes", label: "Recent window", default: 15, suffix: "min" },
  { key: "baselineMinutes", label: "Compared against the trailing", default: 1440, suffix: "min" },
];

export const RULE_TYPES: RuleTypeDef[] = [
  {
    type: "token_consumption",
    label: "Token consumption",
    example: "More than 100K tokens/hour",
    fields: [
      { key: "thresholdTokens", label: "Tokens", default: 100_000 },
      { key: "windowMinutes", label: "Over window", default: 60, suffix: "min" },
    ],
  },
  {
    type: "daily_token_limit",
    label: "Daily token limit",
    example: "Usage exceeds 80% of daily quota",
    fields: [
      { key: "dailyQuotaTokens", label: "Daily quota", default: 1_000_000, suffix: "tokens" },
      { key: "percentThreshold", label: "Alert at", default: 80, suffix: "% of quota" },
    ],
  },
  {
    type: "api_cost",
    label: "API cost",
    example: "Daily spend exceeds $50",
    fields: [{ key: "dailyBudgetUsd", label: "Daily budget", default: 50, suffix: "$" }],
  },
  {
    type: "input_token_spike",
    label: "Input tokens",
    example: "Sudden increase in prompt tokens",
    fields: SPIKE_FIELDS,
  },
  {
    type: "output_token_spike",
    label: "Output tokens",
    example: "Abnormally high response tokens",
    fields: SPIKE_FIELDS,
  },
  {
    type: "rate_limit_429",
    label: "Rate limits",
    example: "HTTP 429 errors increase",
    fields: [
      { key: "countThreshold", label: "429 responses", default: 5 },
      { key: "windowMinutes", label: "Within", default: 15, suffix: "min" },
    ],
  },
  {
    type: "context_window",
    label: "Context window",
    example: "Prompt approaches model context limit",
    fields: [
      { key: "percentThreshold", label: "Alert at", default: 90, suffix: "% of context limit" },
      { key: "windowMinutes", label: "Lookback", default: 15, suffix: "min" },
    ],
  },
  {
    type: "model_usage_anomaly",
    label: "Model usage",
    example: "One model consumes unusually high tokens",
    fields: SPIKE_FIELDS,
  },
  {
    type: "budget_forecast",
    label: "Budget forecast",
    example: "Predicted monthly spend exceeds budget",
    fields: [{ key: "monthlyBudgetUsd", label: "Monthly budget", default: 1000, suffix: "$" }],
  },
  {
    type: "agent_loop",
    label: "Agent loops",
    example: "AI agent repeatedly consumes tokens",
    fields: [
      { key: "callsPerMinuteThreshold", label: "Calls per minute", default: 30 },
      { key: "windowMinutes", label: "Sustained over", default: 5, suffix: "min" },
    ],
  },
];

export function ruleTypeDef(type: RuleType): RuleTypeDef {
  const def = RULE_TYPES.find((t) => t.type === type);
  if (!def) throw new Error(`Unknown rule type: ${type}`);
  return def;
}

export function defaultConfig(type: RuleType): Record<string, number> {
  const out: Record<string, number> = {};
  for (const field of ruleTypeDef(type).fields) out[field.key] = field.default;
  return out;
}
