import { History, LogOut } from "lucide-react";
import { useState, useEffect } from "react";

export default function StaffHeader({ title, tagline, user, onSignOut, onOpenHistory }) {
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
    <header className="kds-header">
      <div className="kds-header-inner">
        {/* Left: Brand logo */}
        <img src="/brand/logo.png" alt="Crispy Haven" className="kds-logo-img" />

        {/* Center: Title (horizontally centered) */}
        <div className="kds-header-center">
          <h1 className="kds-header-title">{title}</h1>
          <span className="kds-header-subtitle">{tagline}</span>
        </div>

        {/* Right: Clock, Staff Badge, Sign Out */}
        <div className="kds-header-tools">
          {onOpenHistory && (
            <button type="button" className="kds-history-button" onClick={onOpenHistory}>
              <History size={16} aria-hidden="true" />
              <span>History</span>
            </button>
          )}
          <div className="kds-clock">
            <span className="kds-clock-dot" aria-hidden="true" />
            <span className="kds-clock-time">{time}</span>
          </div>
          {user && <span className="kds-staff-badge">Kitchen Staff</span>}
          {user && onSignOut && (
            <button
              type="button"
              className="kds-signout"
              onClick={onSignOut}
              title="Sign out from kitchen session"
            >
              <LogOut size={15} aria-hidden="true" />
              <span className="kds-signout-label">Sign out</span>
            </button>
          )}
        </div>
      </div>
    </header>
  );
}