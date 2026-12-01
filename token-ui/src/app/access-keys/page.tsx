"use client";

import { useEffect, useState } from "react";

type Credential = { id: string; name: string; provider: string };
type AccessKey = {
  id: string;
  owner: string;
  last4: string;
  status: "active" | "revoked";
  dailyCapUsd: number | null;
  rpmCap: number | null;
  createdAt: string;
  credential: { id: string; name: string; provider: string };
};
type Revealed = { id: string; issuedUrl: string; secret: string };

export default function AccessKeysPage() {
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [accessKeys, setAccessKeys] = useState<AccessKey[]>([]);
  const [credentialId, setCredentialId] = useState("");
  const [owner, setOwner] = useState("");
  const [dailyCapUsd, setDailyCapUsd] = useState("");
  const [rpmCap, setRpmCap] = useState("");
  const [revealed, setRevealed] = useState<Revealed | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const loadCredentials = () => fetch("/api/credentials").then((r) => r.json()).then((d) => {
    setCredentials(d.credentials);
    if (!credentialId && d.credentials[0]) setCredentialId(d.credentials[0].id);
  });
  const loadAccessKeys = () => fetch("/api/access-keys").then((r) => r.json()).then((d) => setAccessKeys(d.accessKeys));

  useEffect(() => {
    loadCredentials();
    loadAccessKeys();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/access-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          credentialId,
          owner,
          dailyCapUsd: dailyCapUsd ? Number(dailyCapUsd) : undefined,
          rpmCap: rpmCap ? Number(rpmCap) : undefined,
        }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to issue access key");
      setRevealed(body.accessKey);
      setOwner("");
      setDailyCapUsd("");
      setRpmCap("");
      await loadAccessKeys();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  async function regenerate(id: string) {
    const res = await fetch(`/api/access-keys/${id}/regenerate`, { method: "POST" });
    const body = await res.json();
    if (res.ok) {
      setRevealed(body.accessKey);
      await loadAccessKeys();
    }
  }

  async function setStatus(id: string, status: "active" | "revoked") {
    await fetch(`/api/access-keys/${id}`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ status }),
    });
    await loadAccessKeys();
  }

  return (
    <div>
      <h1>Access Keys</h1>
      <p className="lead">
        Issue an engineer or agent a URL and secret — never the real token. Both are shown in full
        exactly once, below; after that only the last 4 characters are visible, and a lost secret is
        regenerated, not revealed.
      </p>

      {revealed && (
        <div className="reveal-box">
          <strong>Save this now — it won&apos;t be shown again.</strong>
          <div>Base URL:</div>
          <code>{typeof window !== "undefined" ? window.location.origin : ""}{revealed.issuedUrl}</code>
          <div>Secret (use as the API key):</div>
          <code>{revealed.secret}</code>
        </div>
      )}

      <form className="panel" onSubmit={onSubmit}>
        <label>
          Credential
          <select value={credentialId} onChange={(e) => setCredentialId(e.target.value)} required>
            {credentials.map((c) => (
              <option key={c.id} value={c.id}>{c.name} ({c.provider})</option>
            ))}
          </select>
        </label>
        <label>
          Owner
          <input value={owner} onChange={(e) => setOwner(e.target.value)} placeholder="e.g. jane@team or checkout-agent" required />
        </label>
        <label>
          Daily spend cap (USD, optional)
          <input value={dailyCapUsd} onChange={(e) => setDailyCapUsd(e.target.value)} placeholder="e.g. 10" type="number" step="0.01" />
        </label>
        <label>
          Requests/min cap (optional)
          <input value={rpmCap} onChange={(e) => setRpmCap(e.target.value)} placeholder="e.g. 60" type="number" />
        </label>
        {error && <span className="error-text">{error}</span>}
        <button type="submit" disabled={submitting || !credentialId}>
          {submitting ? "Issuing…" : "Issue access key"}
        </button>
      </form>

      <h2>Issued keys</h2>
      <table>
        <thead>
          <tr>
            <th>Owner</th>
            <th>Credential</th>
            <th>Key</th>
            <th>Status</th>
            <th>Caps</th>
            <th></th>
          </tr>
        </thead>
        <tbody>
          {accessKeys.map((k) => (
            <tr key={k.id}>
              <td>{k.owner}</td>
              <td>{k.credential.name} ({k.credential.provider})</td>
              <td className="muted">••••{k.last4}</td>
              <td><span className={`badge ${k.status}`}>{k.status}</span></td>
              <td className="muted">
                {k.dailyCapUsd != null ? `$${k.dailyCapUsd}/day` : "—"}
                {k.rpmCap != null ? ` · ${k.rpmCap} rpm` : ""}
              </td>
              <td>
                <button className="secondary" onClick={() => regenerate(k.id)}>Regenerate</button>{" "}
                {k.status === "active" ? (
                  <button className="secondary" onClick={() => setStatus(k.id, "revoked")}>Revoke</button>
                ) : (
                  <button className="secondary" onClick={() => setStatus(k.id, "active")}>Reactivate</button>
                )}
              </td>
            </tr>
          ))}
          {accessKeys.length === 0 && (
            <tr><td colSpan={6} className="muted">No access keys issued yet.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
