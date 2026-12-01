"use client";

import { useEffect, useState } from "react";

type DashboardData = {
  totals: {
    calls: number;
    errors: number;
    errorRate: number;
    tokens: number;
    costUsd: number;
    avgLatencyMs: number;
  };
  perKey: { accessKeyId: string; owner: string; credentialName: string; provider: string; calls: number }[];
  recentCalls: {
    id: string;
    createdAt: string;
    owner: string;
    credentialName: string;
    provider: string;
    method: string;
    endpoint: string;
    status: "ok" | "error";
    statusCode: number;
    latencyMs: number;
    inputTokens: number | null;
    outputTokens: number | null;
    costUsd: number | null;
    errorCode: string | null;
  }[];
};

export default function DashboardPage() {
  const [data, setData] = useState<DashboardData | null>(null);

  useEffect(() => {
    const load = () => fetch("/api/dashboard").then((r) => r.json()).then(setData);
    load();
    const id = setInterval(load, 10_000);
    return () => clearInterval(id);
  }, []);

  return (
    <div>
      <h1>Overview</h1>
      <p className="lead">Agent actions, latency, token spend, and errors — last 24 hours, every call captured automatically.</p>

      {data && (
        <>
          <div className="cards">
            <div className="card">
              <div className="label">Calls</div>
              <div className="value">{data.totals.calls}</div>
            </div>
            <div className="card">
              <div className="label">Avg latency</div>
              <div className="value">{Math.round(data.totals.avgLatencyMs)} ms</div>
            </div>
            <div className="card">
              <div className="label">Tokens</div>
              <div className="value">{data.totals.tokens.toLocaleString()}</div>
            </div>
            <div className="card">
              <div className="label">Cost</div>
              <div className="value">${data.totals.costUsd.toFixed(4)}</div>
            </div>
            <div className="card">
              <div className="label">Error rate</div>
              <div className="value">{(data.totals.errorRate * 100).toFixed(1)}%</div>
            </div>
          </div>

          <h2>By access key</h2>
          <table>
            <thead>
              <tr>
                <th>Owner</th>
                <th>Credential</th>
                <th>Provider</th>
                <th>Calls (24h)</th>
              </tr>
            </thead>
            <tbody>
              {data.perKey.map((k) => (
                <tr key={k.accessKeyId}>
                  <td>{k.owner}</td>
                  <td>{k.credentialName}</td>
                  <td>{k.provider}</td>
                  <td>{k.calls}</td>
                </tr>
              ))}
              {data.perKey.length === 0 && (
                <tr><td colSpan={4} className="muted">No calls yet — issue an access key and point an agent at it.</td></tr>
              )}
            </tbody>
          </table>

          <h2>Recent calls</h2>
          <table>
            <thead>
              <tr>
                <th>Time</th>
                <th>Owner</th>
                <th>Endpoint</th>
                <th>Status</th>
                <th>Latency</th>
                <th>Tokens</th>
                <th>Cost</th>
              </tr>
            </thead>
            <tbody>
              {data.recentCalls.map((c) => (
                <tr key={c.id}>
                  <td className="muted">{new Date(c.createdAt).toLocaleTimeString()}</td>
                  <td>{c.owner}</td>
                  <td>{c.method} /{c.endpoint}</td>
                  <td><span className={`badge ${c.status}`}>{c.statusCode}</span></td>
                  <td>{c.latencyMs} ms</td>
                  <td>{(c.inputTokens ?? 0) + (c.outputTokens ?? 0) || "—"}</td>
                  <td>{c.costUsd != null ? `$${c.costUsd.toFixed(5)}` : "—"}</td>
                </tr>
              ))}
              {data.recentCalls.length === 0 && (
                <tr><td colSpan={7} className="muted">Nothing captured yet.</td></tr>
              )}
            </tbody>
          </table>
        </>
      )}
    </div>
  );
}
