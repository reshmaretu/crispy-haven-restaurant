import React, { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import "./style.css";

function App() {
  const [token, setToken] = useState("");
  const [user, setUser] = useState(null);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [data, setData] = useState(null);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expiresAt, setExpiresAt] = useState(0);

  useEffect(() => {
    if (!token || !expiresAt) return undefined;
    const delay = Math.max(1000, expiresAt - Date.now() - 2 * 60 * 1000);
    const timer = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/v1/auth/refresh", {
          method: "POST",
          headers: { Authorization: "Bearer " + token }
        });
        const body = await response.json().catch(() => ({}));
        if (!response.ok || !body.token) throw new Error("Administrator session refresh failed.");
        setToken(body.token);
        setExpiresAt(Date.now() + 15 * 60 * 1000);
      } catch {
        await revokeToken(token);
        setToken("");
        setUser(null);
        setData(null);
        setExpiresAt(0);
        setError("Your administrator session could not be refreshed. Please sign in again.");
      }
    }, delay);
    return () => window.clearTimeout(timer);
  }, [token, expiresAt]);

  async function api(path, options = {}) {
    const response = await fetch("/api/v1" + path, {
      ...options,
      headers: { "Content-Type": "application/json", ...(token ? { Authorization: "Bearer " + token } : {}), ...(options.headers || {}) }
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(body.error?.message || body.error || "Request failed.");
    return body;
  }
  async function revokeToken(currentToken) {
    try {
      await fetch("/api/v1/auth/logout", {
        method: "POST",
        headers: { Authorization: "Bearer " + currentToken }
      });
    } catch {}
  }

  async function loadOverview(currentToken = token) {
    setBusy(true); setError("");
    try {
      const response = await fetch("/api/v1/admin/overview", { headers: { Authorization: "Bearer " + currentToken } });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (response.status === 401 || response.status === 403) {
          await revokeToken(currentToken);
          setToken("");
          setExpiresAt(0);
          setUser(null);
          setData(null);
          throw new Error("Your administrator session is no longer authorized. Please sign in again.");
        }
        throw new Error(body.error?.message || body.error || "Admin access denied.");
      }
      setData(body);
    } catch (e) {
      setData(null);
      setError(e.message);
    } finally { setBusy(false); }
  }
  async function login(e) {
    e.preventDefault(); setBusy(true); setError("");
    try {
      const result = await api("/auth/login", { method: "POST", body: JSON.stringify({ username, password }) });
      if (result.user?.role !== "administrator") {
        await revokeToken(result.token);
        throw new Error("This account is not assigned the Crispy Haven Application Admin role.");
      }
      setToken(result.token); setExpiresAt(Date.now() + 15 * 60 * 1000); setUser(result.user); setPassword("");
      await loadOverview(result.token);
    } catch (e) { setError(e.message); setToken(""); setExpiresAt(0); setUser(null); }
    finally { setBusy(false); }
  }
  async function logout() {
    try { await api("/auth/logout", { method: "POST" }); } catch {}
    setToken(""); setExpiresAt(0); setUser(null); setData(null); setPassword("");
  }
  if (!token) return <main className="gate"><section className="login panel">
    <div className="eyebrow">CRISPY HAVEN / RESTRICTED</div><h1>Admin Console</h1>
    <p>Authorized application administrators only. Sign in with an account explicitly assigned the Crispy Haven Application Admin role.</p>
    <form onSubmit={login}><label>Username<input autoComplete="username" value={username} onChange={e=>setUsername(e.target.value)} required /></label>
    <label>Password<input type="password" autoComplete="current-password" value={password} onChange={e=>setPassword(e.target.value)} required /></label>
    <button disabled={busy}>{busy ? "Checking access…" : "Sign in securely"}</button></form>
    {error && <p className="error" role="alert">{error}</p>}<small>Local-only interface · No public admin registration</small>
  </section></main>;

  const counts = data?.orders?.byStatus || {};
  return <main className="shell"><header><div><div className="eyebrow">CRISPY HAVEN / OPERATIONS</div><h1>Admin overview</h1><p>Signed in as {user?.name || user?.username}</p></div><button className="secondary" onClick={logout}>Sign out</button></header>
    {error && <p className="error" role="alert">{error}</p>}
    <section className="grid"><article className="panel metric"><span>Total orders</span><strong>{data?.orders?.total ?? "—"}</strong></article>
      {Object.entries(counts).map(([status, count])=><article className="panel metric" key={status}><span>{status}</span><strong>{count}</strong></article>)}</section>
    <section className="panel"><div className="section-head"><h2>Payment attempts</h2></div>
      <div className="grid">{Object.entries(data?.paymentAttempts || {}).map(([status, count]) =>
        <article className="panel metric" key={status}><span>{status}</span><strong>{count}</strong></article>
      )}</div>
    </section>
    <section className="panel"><div className="section-head"><h2>Recent orders</h2><button className="secondary" onClick={()=>loadOverview()} disabled={busy}>{busy?"Refreshing…":"Refresh"}</button></div>
      <div className="table-wrap"><table><thead><tr><th>Public reference</th><th>Status</th><th>Date</th><th>Total</th></tr></thead><tbody>
      {(data?.recentOrders || []).map((o,i)=><tr key={o.publicReference+i}><td>{o.publicReference}</td><td>{o.status}</td><td>{o.date}</td><td>{o.currency} {Number(o.total || 0).toFixed(2)}</td></tr>)}
      {!data?.recentOrders?.length && <tr><td colSpan="4">No order records to display.</td></tr>}</tbody></table></div>
    </section>
    <footer>Read-only overview · Changes to orders, payments, users, and accounting are not exposed here.</footer>
  </main>;
}
createRoot(document.getElementById("root")).render(<App />);
