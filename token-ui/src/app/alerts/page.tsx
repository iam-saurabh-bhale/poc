"use client";

import { useEffect, useState } from "react";
import { RULE_TYPES, defaultConfig, type RuleType } from "@/lib/ruleTypes";

type AccessKeyOption = { id: string; owner: string };

type Rule = {
  id: string;
  type: RuleType;
  accessKeyId: string | null;
  accessKey: { id: string; owner: string } | null;
  config: Record<string, number>;
  webhookUrl: string | null;
  status: "active" | "paused";
  createdAt: string;
  alerts: { id: string; message: string; value: number; triggeredAt: string }[];
};

type Alert = {
  id: string;
  value: number;
  message: string;
  status: "open" | "resolved";
  triggeredAt: string;
  resolvedAt: string | null;
  rule: { type: RuleType; accessKey: { owner: string } | null };
};

export default function AlertsPage() {
  const [accessKeys, setAccessKeys] = useState<AccessKeyOption[]>([]);
  const [rules, setRules] = useState<Rule[]>([]);
  const [alerts, setAlerts] = useState<Alert[]>([]);

  const [type, setType] = useState<RuleType>("token_consumption");
  const [accessKeyId, setAccessKeyId] = useState<string>("");
  const [config, setConfig] = useState<Record<string, number>>(defaultConfig("token_consumption"));
  const [webhookUrl, setWebhookUrl] = useState("");
  const [defaultWebhookConfigured, setDefaultWebhookConfigured] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [checking, setChecking] = useState(false);

  const selectedDef = RULE_TYPES.find((t) => t.type === type)!;

  const loadAccessKeys = () =>
    fetch("/api/access-keys")
      .then((r) => r.json())
      .then((d) => setAccessKeys(d.accessKeys.map((k: any) => ({ id: k.id, owner: k.owner }))));
  const loadRules = () =>
    fetch("/api/rules")
      .then((r) => r.json())
      .then((d) => {
        setRules(d.rules);
        setDefaultWebhookConfigured(Boolean(d.defaultWebhookConfigured));
      });
  const loadAlerts = () => fetch("/api/alerts").then((r) => r.json()).then((d) => setAlerts(d.alerts));

  useEffect(() => {
    loadAccessKeys();
    loadRules();
    loadAlerts();
  }, []);

  function onTypeChange(next: RuleType) {
    setType(next);
    setConfig(defaultConfig(next));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/rules", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          type,
          accessKeyId: accessKeyId || null,
          config,
          webhookUrl: webhookUrl || null,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to create rule");
      setWebhookUrl("");
      await loadRules();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  async function setRuleStatus(id: string, status: "active" | "paused") {
    await fetch(`/api/rules/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await loadRules();
  }

  async function deleteRule(id: string) {
    await fetch(`/api/rules/${id}`, { method: "DELETE" });
    await loadRules();
    await loadAlerts();
  }

  async function resolveAlert(id: string) {
    await fetch(`/api/alerts/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status: "resolved" }),
    });
    await loadAlerts();
    await loadRules();
  }

  async function checkNow() {
    setChecking(true);
    try {
      await fetch("/api/rules/evaluate", { method: "POST" });
      await Promise.all([loadRules(), loadAlerts()]);
    } finally {
      setChecking(false);
    }
  }

  return (
    <div>
      <h1>Alerts</h1>
      <p className="lead">
        Build a rule from dropdowns, no code. Each metric ships a recommended default — a blank
        form is already a sane rule. One open alert per rule, never a flood of duplicates.
      </p>

      <form className="panel" onSubmit={onSubmit}>
        <label>
          Alert type
          <select value={type} onChange={(e) => onTypeChange(e.target.value as RuleType)}>
            {RULE_TYPES.map((t) => (
              <option key={t.type} value={t.type}>{t.label}</option>
            ))}
          </select>
        </label>
        <p className="muted" style={{ margin: "-4px 0 4px", fontSize: 13 }}>Example: {selectedDef.example}</p>

        <label>
          Applies to
          <select value={accessKeyId} onChange={(e) => setAccessKeyId(e.target.value)}>
            <option value="">All access keys (account-wide)</option>
            {accessKeys.map((k) => (
              <option key={k.id} value={k.id}>{k.owner}</option>
            ))}
          </select>
        </label>

        {selectedDef.fields.map((f) => (
          <label key={f.key}>
            {f.label}{f.suffix ? ` (${f.suffix})` : ""}
            <input
              type="number"
              value={config[f.key] ?? f.default}
              onChange={(e) => setConfig({ ...config, [f.key]: Number(e.target.value) })}
            />
          </label>
        ))}

        <label>
          Notify via webhook (optional)
          <input
            type="text"
            value={webhookUrl}
            onChange={(e) => setWebhookUrl(e.target.value)}
            placeholder={
              defaultWebhookConfigured
                ? "Leave blank to use the org-wide Slack webhook"
                : "e.g. a Slack incoming-webhook URL"
            }
          />
        </label>

        {error && <span className="error-text">{error}</span>}
        <button type="submit" disabled={submitting}>{submitting ? "Creating…" : "Create rule"}</button>
      </form>

      <h2>
        Open alerts
        <button className="secondary" style={{ marginLeft: 12 }} onClick={checkNow} disabled={checking}>
          {checking ? "Checking…" : "Check now"}
        </button>
      </h2>
      <table>
        <thead>
          <tr>
            <th>Alert</th>
            <th>Scope</th>
            <th>Detail</th>
            <th>Since</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {alerts.filter((a) => a.status === "open").map((a) => (
            <tr key={a.id}>
              <td>{RULE_TYPES.find((t) => t.type === a.rule.type)?.label ?? a.rule.type}</td>
              <td>{a.rule.accessKey?.owner ?? "All access keys"}</td>
              <td>{a.message}</td>
              <td className="muted">{new Date(a.triggeredAt).toLocaleString()}</td>
              <td><button className="secondary" onClick={() => resolveAlert(a.id)}>Resolve</button></td>
            </tr>
          ))}
          {alerts.filter((a) => a.status === "open").length === 0 && (
            <tr><td colSpan={5} className="muted">Nothing open right now.</td></tr>
          )}
        </tbody>
      </table>

      <h2>Rules</h2>
      <table>
        <thead>
          <tr>
            <th>Alert type</th>
            <th>Scope</th>
            <th>Config</th>
            <th>Status</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {rules.map((r) => (
            <tr key={r.id}>
              <td>{RULE_TYPES.find((t) => t.type === r.type)?.label ?? r.type}</td>
              <td>{r.accessKey?.owner ?? "All access keys"}</td>
              <td className="muted">
                {Object.entries(r.config).map(([k, v]) => `${k}=${v}`).join(", ")}
                {r.alerts.length > 0 && <div style={{ color: "var(--bad)" }}>● open: {r.alerts[0].message}</div>}
              </td>
              <td><span className={`badge ${r.status === "active" ? "active" : "revoked"}`}>{r.status}</span></td>
              <td>
                {r.status === "active" ? (
                  <button className="secondary" onClick={() => setRuleStatus(r.id, "paused")}>Pause</button>
                ) : (
                  <button className="secondary" onClick={() => setRuleStatus(r.id, "active")}>Resume</button>
                )}{" "}
                <button className="secondary" onClick={() => deleteRule(r.id)}>Delete</button>
              </td>
            </tr>
          ))}
          {rules.length === 0 && (
            <tr><td colSpan={5} className="muted">No rules configured yet.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
