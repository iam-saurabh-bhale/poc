"use client";

import { useEffect, useState } from "react";

type Credential = {
  id: string;
  name: string;
  provider: "openai" | "gemini";
  last4: string;
  createdAt: string;
  _count: { accessKeys: number };
};

export default function CredentialsPage() {
  const [credentials, setCredentials] = useState<Credential[]>([]);
  const [name, setName] = useState("");
  const [provider, setProvider] = useState<"openai" | "gemini">("openai");
  const [token, setToken] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const load = () => fetch("/api/credentials").then((r) => r.json()).then((d) => setCredentials(d.credentials));

  useEffect(() => {
    load();
  }, []);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/credentials", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ name, provider, token }),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body.error ?? "Failed to save credential");
      setName("");
      setToken("");
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div>
      <h1>Credentials</h1>
      <p className="lead">
        Real provider tokens, saved once. Nothing here is ever shown in full again — only the last 4
        characters — and a lost or compromised token is replaced, not revealed.
      </p>

      <form className="panel" onSubmit={onSubmit}>
        <label>
          Name
          <input value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Production OpenAI" required />
        </label>
        <label>
          Provider
          <select value={provider} onChange={(e) => setProvider(e.target.value as "openai" | "gemini")}>
            <option value="openai">OpenAI (GPT / ChatGPT)</option>
            <option value="gemini">Google Gemini</option>
          </select>
        </label>
        <label>
          Token
          <input value={token} onChange={(e) => setToken(e.target.value)} placeholder="sk-..." type="password" required />
        </label>
        {error && <span className="error-text">{error}</span>}
        <button type="submit" disabled={submitting}>{submitting ? "Saving…" : "Save credential"}</button>
      </form>

      <h2>Saved credentials</h2>
      <table>
        <thead>
          <tr>
            <th>Name</th>
            <th>Provider</th>
            <th>Token</th>
            <th>Access keys</th>
            <th>Created</th>
          </tr>
        </thead>
        <tbody>
          {credentials.map((c) => (
            <tr key={c.id}>
              <td>{c.name}</td>
              <td>{c.provider}</td>
              <td className="muted">••••{c.last4}</td>
              <td>{c._count.accessKeys}</td>
              <td className="muted">{new Date(c.createdAt).toLocaleDateString()}</td>
            </tr>
          ))}
          {credentials.length === 0 && (
            <tr><td colSpan={5} className="muted">No credentials saved yet.</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
