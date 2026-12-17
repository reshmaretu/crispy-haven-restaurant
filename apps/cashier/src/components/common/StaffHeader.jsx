import { useState, useEffect } from "react";
import { LogOut } from "lucide-react";
import Clock from "./Clock.jsx";

export default function StaffHeader({ title, tagline, user, onSignOut }) {
  const [time, setTime] = useState(() => {
    const now = new Date();
    return now.toLocaleTimeString("en-US", {
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hour12: true,
    });
  });

  useEffect(() => {
    const timer = setInterval(() => {
      setTime(() => {
        const now = new Date();
        return now.toLocaleTimeString("en-US", {
          hour: "2-digit",
          minute: "2-digit",
          second: "2-digit",
          hour12: true,
        });
      });
    }, 1000);
    return () => clearInterval(timer);
  }, []);

  return (
    <header className="cashier-header">
      <div className="cashier-header-inner">
        <img className="cashier-logo-img" src="/brand/logo.png" alt="Crispy Haven" />
        <div className="cashier-header-center">
          <h1 className="cashier-header-title">{title}</h1>
          {tagline && <span className="cashier-header-subtitle">{tagline}</span>}
        </div>
        <div className="cashier-header-tools">
          <div className="cashier-clock">
            <span className="cashier-clock-dot" aria-hidden="true" />
            <span className="cashier-clock-time">{time}</span>
          </div>
          {user && <span className="cashier-staff-badge">Cashier Staff</span>}
          {user && onSignOut && (
            <button
              type="button"
              className="cashier-signout"
              onClick={onSignOut}
              title="Sign out from cashier session"
            >
              <LogOut size={15} aria-hidden="true" />
              <span className="cashier-signout-label">Sign out</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}
