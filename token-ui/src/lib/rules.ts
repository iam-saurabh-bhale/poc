import { prisma } from "@/lib/prisma";
import { getContextWindow, type ProviderName } from "@/lib/providers";
import { defaultConfig, type RuleType } from "@/lib/ruleTypes";
import type { Rule } from "@prisma/client";

// The rules engine: runs on a timer (see instrumentation.ts), evaluates
// every active Rule against Call/Metric data, and opens/updates/resolves
// one Alert per rule — never a flood of duplicates for the same ongoing
// breach (see docs/ARCHITECTURE.md's Alerting & Notifications section).

interface EvalResult {
  triggered: boolean;
  value: number;
  message: string;
}

function cfg(rule: Rule): Record<string, number> {
  return { ...defaultConfig(rule.type as RuleType), ...((rule.config as Record<string, number>) ?? {}) };
}

function scopeWhere(rule: Rule) {
  return rule.accessKeyId ? { accessKeyId: rule.accessKeyId } : {};
}

async function evalTokenConsumption(rule: Rule): Promise<EvalResult> {
  const { thresholdTokens, windowMinutes } = cfg(rule);
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const agg = await prisma.metric.aggregate({
    where: { name: "tokens", timestamp: { gte: since }, ...scopeWhere(rule) },
    _sum: { value: true },
  });
  const total = agg._sum.value ?? 0;
  return {
    triggered: total > thresholdTokens,
    value: total,
    message: `${Math.round(total).toLocaleString()} tokens in the last ${windowMinutes}m (threshold ${thresholdTokens.toLocaleString()})`,
  };
}

async function evalDailyTokenLimit(rule: Rule): Promise<EvalResult> {
  const { dailyQuotaTokens, percentThreshold } = cfg(rule);
  const since = new Date(Date.now() - 24 * 60 * 60_000); // rolling 24h, not calendar day
  const agg = await prisma.metric.aggregate({
    where: { name: "tokens", timestamp: { gte: since }, ...scopeWhere(rule) },
    _sum: { value: true },
  });
  const total = agg._sum.value ?? 0;
  const pct = dailyQuotaTokens > 0 ? (total / dailyQuotaTokens) * 100 : 0;
  return {
    triggered: pct >= percentThreshold,
    value: pct,
    message: `${Math.round(total).toLocaleString()} / ${dailyQuotaTokens.toLocaleString()} tokens in the last 24h (${pct.toFixed(1)}%, threshold ${percentThreshold}%)`,
  };
}

async function evalApiCost(rule: Rule): Promise<EvalResult> {
  const { dailyBudgetUsd } = cfg(rule);
  const since = new Date(Date.now() - 24 * 60 * 60_000);
  const agg = await prisma.metric.aggregate({
    where: { name: "cost_usd", timestamp: { gte: since }, ...scopeWhere(rule) },
    _sum: { value: true },
  });
  const total = agg._sum.value ?? 0;
  return {
    triggered: total > dailyBudgetUsd,
    value: total,
    message: `$${total.toFixed(2)} spent in the last 24h (budget $${dailyBudgetUsd.toFixed(2)})`,
  };
}

/** Shared by input/output token spikes and the per-model anomaly check:
 * compares a short recent window's rate (sum/minute) against a longer
 * trailing baseline's rate. Needs at least one call of history in the
 * baseline window to avoid flagging a cold start as a "spike". */
function spikeRatio(recentRate: number, baselineRate: number): number {
  if (baselineRate <= 0) return recentRate > 0 ? 100 : 0;
  return ((recentRate - baselineRate) / baselineRate) * 100;
}

async function evalFieldSpike(rule: Rule, field: "inputTokens" | "outputTokens", label: string): Promise<EvalResult> {
  const { spikePercent, recentMinutes, baselineMinutes } = cfg(rule);
  const now = Date.now();
  const recentSince = new Date(now - recentMinutes * 60_000);
  const baselineSince = new Date(now - (recentMinutes + baselineMinutes) * 60_000);

  // Sum both fields always — keeps the query's shape static (easy to
  // type) and the cost of the extra sum is negligible either way.
  const [recent, baseline] = await Promise.all([
    prisma.call.aggregate({
      where: { ...scopeWhere(rule), createdAt: { gte: recentSince } },
      _sum: { inputTokens: true, outputTokens: true },
      _count: true,
    }),
    prisma.call.aggregate({
      where: { ...scopeWhere(rule), createdAt: { gte: baselineSince, lt: recentSince } },
      _sum: { inputTokens: true, outputTokens: true },
      _count: true,
    }),
  ]);

  if (baseline._count === 0) {
    return { triggered: false, value: 0, message: "not enough history yet to establish a baseline" };
  }

  const recentSum = (field === "inputTokens" ? recent._sum.inputTokens : recent._sum.outputTokens) ?? 0;
  const baselineSum = (field === "inputTokens" ? baseline._sum.inputTokens : baseline._sum.outputTokens) ?? 0;
  const recentRate = recentSum / recentMinutes;
  const baselineRate = baselineSum / baselineMinutes;
  const pct = spikeRatio(recentRate, baselineRate);

  return {
    triggered: recent._count > 0 && pct >= spikePercent,
    value: pct,
    message: `${label} running ${pct.toFixed(0)}% above baseline (${recentRate.toFixed(0)}/min recent vs ${baselineRate.toFixed(0)}/min baseline)`,
  };
}

async function evalRateLimit429(rule: Rule): Promise<EvalResult> {
  const { countThreshold, windowMinutes } = cfg(rule);
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const count = await prisma.call.count({
    where: { ...scopeWhere(rule), statusCode: 429, createdAt: { gte: since } },
  });
  return {
    triggered: count >= countThreshold,
    value: count,
    message: `${count} HTTP 429 response(s) in the last ${windowMinutes}m (threshold ${countThreshold})`,
  };
}

async function evalContextWindow(rule: Rule): Promise<EvalResult> {
  const { percentThreshold, windowMinutes } = cfg(rule);
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const calls = await prisma.call.findMany({
    where: { ...scopeWhere(rule), createdAt: { gte: since }, inputTokens: { not: null }, model: { not: null } },
    include: { accessKey: { include: { credential: true } } },
    orderBy: { inputTokens: "desc" },
    take: 100,
  });

  let worst: { pct: number; model: string; inputTokens: number; contextWindow: number } | null = null;
  for (const call of calls) {
    if (!call.model || call.inputTokens == null) continue;
    const contextWindow = getContextWindow(call.accessKey.credential.provider as ProviderName, call.model);
    if (!contextWindow) continue;
    const pct = (call.inputTokens / contextWindow) * 100;
    if (!worst || pct > worst.pct) worst = { pct, model: call.model, inputTokens: call.inputTokens, contextWindow };
  }

  if (!worst) {
    return { triggered: false, value: 0, message: "no calls with a known context window in range" };
  }
  return {
    triggered: worst.pct >= percentThreshold,
    value: worst.pct,
    message: `${worst.model}: prompt used ${worst.inputTokens.toLocaleString()}/${worst.contextWindow.toLocaleString()} tokens (${worst.pct.toFixed(1)}% of context, threshold ${percentThreshold}%)`,
  };
}

async function evalModelUsageAnomaly(rule: Rule): Promise<EvalResult> {
  const { spikePercent, recentMinutes, baselineMinutes } = cfg(rule);
  const now = Date.now();
  const recentSince = new Date(now - recentMinutes * 60_000);
  const baselineSince = new Date(now - (recentMinutes + baselineMinutes) * 60_000);

  const [recentGroups, baselineGroups] = await Promise.all([
    prisma.call.groupBy({
      by: ["model"],
      where: { ...scopeWhere(rule), createdAt: { gte: recentSince }, model: { not: null } },
      _sum: { inputTokens: true, outputTokens: true },
    }),
    prisma.call.groupBy({
      by: ["model"],
      where: { ...scopeWhere(rule), createdAt: { gte: baselineSince, lt: recentSince }, model: { not: null } },
      _sum: { inputTokens: true, outputTokens: true },
    }),
  ]);

  const baselineByModel = new Map(
    baselineGroups.map((g) => [g.model, (g._sum.inputTokens ?? 0) + (g._sum.outputTokens ?? 0)])
  );

  let worst: { model: string; pct: number; recentRate: number; baselineRate: number } | null = null;
  for (const g of recentGroups) {
    if (!g.model) continue;
    const recentTokens = (g._sum.inputTokens ?? 0) + (g._sum.outputTokens ?? 0);
    const baselineTokens = baselineByModel.get(g.model) ?? 0;
    const recentRate = recentTokens / recentMinutes;
    const baselineRate = baselineTokens / baselineMinutes;
    const pct = spikeRatio(recentRate, baselineRate);
    if (!worst || pct > worst.pct) worst = { model: g.model, pct, recentRate, baselineRate };
  }

  if (!worst || baselineGroups.length === 0) {
    return { triggered: false, value: 0, message: "not enough history yet to establish a baseline" };
  }
  return {
    triggered: worst.pct >= spikePercent,
    value: worst.pct,
    message: `${worst.model} running ${worst.pct.toFixed(0)}% above its baseline (${worst.recentRate.toFixed(0)}/min recent vs ${worst.baselineRate.toFixed(0)}/min baseline)`,
  };
}

async function evalBudgetForecast(rule: Rule): Promise<EvalResult> {
  const { monthlyBudgetUsd } = cfg(rule);
  const now = new Date();
  const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
  const daysInMonth = new Date(now.getFullYear(), now.getMonth() + 1, 0).getDate();
  const daysElapsed = Math.max((now.getTime() - startOfMonth.getTime()) / 86_400_000, 1 / 24);

  const agg = await prisma.metric.aggregate({
    where: { name: "cost_usd", timestamp: { gte: startOfMonth }, ...scopeWhere(rule) },
    _sum: { value: true },
  });
  const spendSoFar = agg._sum.value ?? 0;
  const projected = (spendSoFar / daysElapsed) * daysInMonth;

  return {
    triggered: projected > monthlyBudgetUsd,
    value: projected,
    message: `Projected month: $${projected.toFixed(2)} (budget $${monthlyBudgetUsd.toFixed(2)}) — $${spendSoFar.toFixed(2)} spent over ${daysElapsed.toFixed(1)} of ${daysInMonth} days`,
  };
}

async function evalAgentLoop(rule: Rule): Promise<EvalResult> {
  const { callsPerMinuteThreshold, windowMinutes } = cfg(rule);
  const since = new Date(Date.now() - windowMinutes * 60_000);
  const count = await prisma.call.count({ where: { ...scopeWhere(rule), createdAt: { gte: since } } });
  const rate = count / windowMinutes;
  return {
    triggered: rate >= callsPerMinuteThreshold,
    value: rate,
    message: `${rate.toFixed(1)} calls/min over the last ${windowMinutes}m (${count} calls, threshold ${callsPerMinuteThreshold}/min)`,
  };
}

async function evaluateRule(rule: Rule): Promise<EvalResult> {
  switch (rule.type as RuleType) {
    case "token_consumption":
      return evalTokenConsumption(rule);
    case "daily_token_limit":
      return evalDailyTokenLimit(rule);
    case "api_cost":
      return evalApiCost(rule);
    case "input_token_spike":
      return evalFieldSpike(rule, "inputTokens", "Input tokens");
    case "output_token_spike":
      return evalFieldSpike(rule, "outputTokens", "Output tokens");
    case "rate_limit_429":
      return evalRateLimit429(rule);
    case "context_window":
      return evalContextWindow(rule);
    case "model_usage_anomaly":
      return evalModelUsageAnomaly(rule);
    case "budget_forecast":
      return evalBudgetForecast(rule);
    case "agent_loop":
      return evalAgentLoop(rule);
  }
}

async function notify(rule: Rule, message: string, kind: "opened" | "resolved") {
  console.log(`[alert ${kind}] ${rule.type} (${rule.accessKeyId ?? "account-wide"}): ${message}`);
  if (!rule.webhookUrl) return;
  try {
    await fetch(rule.webhookUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text: `[${kind}] ${rule.type}: ${message}`, ruleId: rule.id, type: rule.type, kind }),
    });
  } catch (err) {
    console.error(`[rules] webhook delivery failed for rule ${rule.id}:`, err);
  }
}

async function applyResult(rule: Rule, result: EvalResult) {
  const openAlert = await prisma.alert.findFirst({ where: { ruleId: rule.id, status: "open" } });

  if (result.triggered) {
    if (openAlert) {
      // Still breaching — update in place, no duplicate notification.
      await prisma.alert.update({ where: { id: openAlert.id }, data: { value: result.value, message: result.message } });
    } else {
      await prisma.alert.create({ data: { ruleId: rule.id, value: result.value, message: result.message } });
      await notify(rule, result.message, "opened");
    }
  } else if (openAlert) {
    await prisma.alert.update({
      where: { id: openAlert.id },
      data: { status: "resolved", resolvedAt: new Date() },
    });
    await notify(rule, result.message, "resolved");
  }
}

export async function evaluateAllRules(): Promise<void> {
  const rules = await prisma.rule.findMany({ where: { status: "active" } });
  for (const rule of rules) {
    try {
      const result = await evaluateRule(rule);
      await applyResult(rule, result);
    } catch (err) {
      console.error(`[rules] failed to evaluate rule ${rule.id} (${rule.type}):`, err);
    }
  }
}
