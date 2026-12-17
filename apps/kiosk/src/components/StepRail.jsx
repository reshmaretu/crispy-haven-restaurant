import { useEffect, useState } from "react";
import { motion } from "motion/react";
import { Check } from "lucide-react";

const STEPS = [
  { id: "menu", label: "Select" },
  { id: "cart", label: "Review" },
  { id: "confirm", label: "Confirm" }
];

/**
 * Order progress step rail: Select -> Review -> Confirm.
 *
 * Dot states: completed steps (index < activeIndex) = green checkmark;
 * active step = red dot; pending steps = white dot.
 *
 * Bars:
 * - static green track: fully completed segments strictly before the
 *   completing segment (instant, no re-animation)
 * - completing segment (step activeIndex-1 -> activeIndex): full red bar
 *   with green growing over it left->right (red -> green), animated on mount
 * - active forward segment (step activeIndex -> activeIndex+1): red bar
 *   growing from the active dot toward the next dot
 *
 * The active dot springs once the completing bar has reached it (1s after
 * mount when there is a completing bar, immediately on the first screen).
 */
export default function StepRail({ step }) {
  if (!step) return null;
  const n = STEPS.length; // 3
  const last = n - 1; // index of the final step
  const at = STEPS.findIndex((s) => s.id === step);
  const activeIndex = Math.max(at, 0);
  const isFinal = activeIndex === last;
  const [springStep, setSpringStep] = useState(-1);

  // The completing segment animates red -> green; spring the active dot
  // once that bar has reached it (1s). On the first screen there is no
  // completing bar, so spring the active dot immediately.
  const completing = activeIndex >= 1;
  const reachMs = completing ? 1000 : 0;
  useEffect(() => {
    if (activeIndex < 0) return;
    const t1 = setTimeout(() => setSpringStep(activeIndex), reachMs);
    const t2 = setTimeout(() => setSpringStep(-1), reachMs + 700);
    return () => { clearTimeout(t1); clearTimeout(t2); };
  }, [activeIndex, completing, reachMs]);

  // Dots are laid out in equal thirds across the rail, so dot i's centre
  // sits at (i + 0.5) / n of the rail width. The track runs dot-1 centre
  // -> dot-last centre.
  const trackStart = (0.5 / n) * 100;   // dot-1 centre, % of rail (16.67%)
  const trackWidth = ((n - 1) / n) * 100; // dot-1 -> dot-last centre, % of rail (66.66%)
  const segmentWidth = trackWidth / last; // one segment, % of rail (33.33%)

  // Static green completed track: dot-1 centre -> dot-activeIndex centre
  // (all fully completed segments before the completing segment).
  const staticGreenWidth = Math.max(0, activeIndex - 1) * segmentWidth;

  // Completing segment (red base, green fill growing over it):
  // dot-(activeIndex-1) centre -> active dot centre.
  const completingLeft = completing ? trackStart + (activeIndex - 1) * segmentWidth : 0;
  const completingWidth = completing ? segmentWidth : 0;

  // Active forward segment (red, growing): active dot centre -> next dot centre.
  const activeForward = activeIndex < last;
  const activeForwardLeft = activeForward ? trackStart + activeIndex * segmentWidth : 0;
  const activeForwardWidth = activeForward ? segmentWidth : 0;

  return (
    <nav className="step-rail flex-1 justify-between items-center" aria-label="Order progress">
      {/* full grey track: dot-1 centre -> dot-last centre */}
      <span
        className="step-track"
        style={{ left: `${trackStart}%`, width: `${trackWidth}%` }}
        aria-hidden="true"
      />
      {/* static green completed track: dot-1 centre -> active step centre */}
      {staticGreenWidth > 0 && (
        <span
          className="step-done"
          style={{ left: `${trackStart}%`, width: `${staticGreenWidth}%`, background: "#15803d" }}
          aria-hidden="true"
        />
      )}
      {/* completing segment: full red bar with green growing over it */}
      {completingWidth > 0 && (
        <>
          <span
            className="step-connector-base"
            style={{ left: `${completingLeft}%`, width: `${completingWidth}%`, background: "var(--brand)" }}
            aria-hidden="true"
          />
          <motion.span
            className="step-connector-fill"
            style={{ left: `${completingLeft}%`, width: 0, background: "#15803d" }}
            key={`greenfill-${step}`}
            initial={{ width: 0 }}
            animate={{ width: `${completingWidth}%` }}
            transition={{ duration: 1, ease: "cubic-bezier(0.42, 0, 1, 1)" }}
            aria-hidden="true"
          />
        </>
      )}
      {/* active forward segment (red, growing toward the next dot) */}
      {activeForwardWidth > 0 && (
        <motion.span
          className="step-progress"
          style={{ left: `${activeForwardLeft}%`, width: 0, background: "var(--brand)" }}
          key={`active-${step}`}
          initial={{ width: 0 }}
          animate={{ width: `${activeForwardWidth}%` }}
          transition={{ duration: 1, ease: "cubic-bezier(0.42, 0, 1, 1)" }}
          aria-hidden="true"
        />
      )}
      {STEPS.map((s, i) => {
        const done = i < activeIndex;
        const active = i === activeIndex;
        return (
          <span key={`step-${s.id}`} className={`step${done ? " is-done" : ""}${active ? " is-active" : ""}`} aria-current={i === activeIndex ? "step" : undefined} data-state={done ? "done" : active ? "active" : "pending"}>
            <span className={`step-marker${springStep === i ? " is-springing" : ""}`} data-state={done ? "done" : active ? "active" : "pending"}>
              {done ? <Check size={13} strokeWidth={2.5} strokeLinecap="round" strokeLinejoin="round" /> : i + 1}
            </span>
            <span className="step-index">STEP {i + 1}</span>
            <span className="step-title">{s.label}</span>
          </span>
        );
      })}
    </nav>
  );
}
