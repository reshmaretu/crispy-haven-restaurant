import { useState } from "react";
import { Auth } from "../../lib/api.js";

export default function StaffLoginModal({ title, allowedRoles, onAuthorized }) {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const handleSubmit = async (event) => {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    const username = String(form.get("username") || "").trim();
    const password = String(form.get("password") || "");
    if (!username || !password) {
      setError("Enter both username and password.");
      return;
    }

    setBusy(true);
    setError("");
    try {
      const user = await Auth.login(username, password);
      if (!allowedRoles.includes(user.role)) {
        await Auth.logout();
        setError("This account is not allowed to open this screen.");
        return;
      }
      onAuthorized(user);
    } catch (err) {
      setError(err?.message || "Unable to sign in.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="auth-overlay" role="dialog" aria-modal="true">
      <form className="auth-modal" onSubmit={handleSubmit} autoComplete="off">
        <div className="auth-header">
          <img className="brand-logo" src="/brand/logo.png" alt="Crispy Haven" />
          <div>
            <h2>{title}</h2>
            <p className="muted">Staff access required</p>
          </div>
        </div>
        <label className="field-stack">
          <span>Username</span>
          <input name="username" type="text" autoComplete="username" placeholder="cashier" />
        </label>
        <label className="field-stack">
          <span>Password</span>
          <input name="password" type="password" autoComplete="current-password" placeholder="••••••••" />
        </label>
        {error && <p className="status-message error"><span>×</span> {error}</p>}
        <button type="submit" className="primary-button" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </div>
  );
}
