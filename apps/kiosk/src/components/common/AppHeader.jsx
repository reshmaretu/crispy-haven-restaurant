import { Activity, Check } from "lucide-react";
import { useEffect, useState } from "react";
import Clock from "./Clock.jsx";

const STEPS = [
  { id: "menu", label: "Select" },
  { id: "cart", label: "Review" },
  { id: "confirm", label: "Confirm" }
];

export default function AppHeader({ title = "Crispy Haven", tagline, step, motionEnabled, setMotionEnabled }) {
  const at = STEPS.findIndex((s) => s.id === step);
  const activeIndex = Math.max(at, 0);
  const [springStep, setSpringStep] = useState(-1);

  // Spring the step dot the moment it is reached (becomes the active step).
  useEffect(() => {
    if (activeIndex < 0) return;
    setSpringStep(activeIndex);
    const timer = setTimeout(() => setSpringStep(-1), 700);
    return () => clearTimeout(timer);
  }, [activeIndex]);

  // Overall order progress (0% on step 1, 100% on the final step).
  const progressPct = STEPS.length <= 1 ? 100 : (activeIndex / (STEPS.length - 1)) * 100;

  return (
    <header className="app-header">
      <div className="brand">
        <img className="brand-logo" src="/brand/logo.png" alt="Crispy Haven" />
        <div>
          <h1 className="brand-name">{title}</h1>
          {tagline && <p className="brand-tag">{tagline}</p>}
        </div>
      </div>
      {step && (
        <nav className="step-rail flex-1 justify-center items-center" aria-label="Order progress">
          <span className="step-track" aria-hidden="true" />
          <span className="step-progress" style={{ width: `${progressPct}%` }} aria-hidden="true" />
          {STEPS.map((s, i) => {
            const done = i < activeIndex;
            const active = i === activeIndex;
            const last = i === STEPS.length - 1;
            return (
              <span key={s.id} className={`step${done ? " is-done" : ""}${active ? " is-active" : ""}`} aria-current={i === activeIndex ? "step" : undefined} data-state={done ? "done" : active ? "active" : "pending"}>
                <span className={`step-marker${springStep === i ? " is-springing" : ""}`} data-state={done ? "done" : active ? "active" : "pending"}>
                  {done ? <Check size={13} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" /> : i + 1}
                </span>
                <span className="step-index">STEP {i + 1}</span>
                <span className="step-title">{s.label}</span>
                {!last && <span className={`step-connector${done ? " is-done" : ""}${active ? " is-active" : ""}`} data-state={done ? "done" : active ? "active" : "pending"} aria-hidden="true" />}
              </span>
            );
          })}
        </nav>
      )}
      <div className="header-tools">
        <Clock className="header-clock" />
        {motionEnabled !== undefined && setMotionEnabled && (
          <button
            type="button"
            className={`motion-pill ${motionEnabled ? "motion-pill--on" : "motion-pill--off"}`}
            onClick={(e) => { e.stopPropagation(); setMotionEnabled(!motionEnabled); }}
            aria-pressed={motionEnabled}
            title="Toggle motion effects"
          >
            <Activity size={13} aria-hidden="true" className="motion-pill-icon" />
            <span>{motionEnabled ? "Motion: On" : "Motion: Off"}</span>
            <span className="motion-dot" aria-hidden="true" />
          </button>
        )}
      </div>
    </header>
  );
}
