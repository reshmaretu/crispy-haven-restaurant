import { Activity } from "lucide-react";
import { motion } from "motion/react";
import StepRail from "./StepRail.jsx";

export default function AppHeader({
  step,
  motionEnabled,
  setMotionEnabled,
  flat = false,
}) {
  return (
    <header className={`app-header${flat ? " app-header--flat" : ""}`}>
      <div className="header-top">
        <img className="brand-logo" src="/brand/logo.png" alt="Crispy Haven" />
        {step && (
          <nav className="step-rail" aria-label="Order progress">
            <StepRail key={step} step={step} />
          </nav>
        )}
        <div className="header-tools">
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
      </div>
    </header>
  );
}
