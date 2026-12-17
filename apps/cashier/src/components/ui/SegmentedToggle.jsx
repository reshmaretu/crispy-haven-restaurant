/**
 * SegmentedToggle — the conjoined single-choice control required by section 9
 * ([ None ] [ Senior Citizen ] [ PWD ] and [ Card ] [ Cash ]).
 *
 * The selected pill is carried by an absolutely positioned indicator that slides
 * between options, so the change reads as one moving element (section 25) instead
 * of two repaints. Options are never empty, so a choice can not be deselected.
 *
 * `options`: [{ value, label, icon? }]  — `value` is sent to the API as-is.
 */
import { useEffect, useRef } from "react";
import { motion, useReducedMotion } from "motion/react";

export default function SegmentedToggle({ label, value, options, onChange, compact = false, name }) {
  const activeIndex = Math.max(0, options.findIndex((option) => option.value === value));
  const listRef = useRef(null);
  const reduceMotion = useReducedMotion();

  // Position the sliding indicator under the active button. Measured (not guessed)
  // so it stays correct with any label length, icon, font size or zoom level.
  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const place = () => {
      const active = list.querySelector('.segment-button[aria-checked="true"]');
      if (!active) return;
      const listBox = list.getBoundingClientRect();
      const box = active.getBoundingClientRect();
      // Indicator is inset by the same 0.2rem as the control padding, so subtract it here.
      list.style.setProperty("--segment-indicator-x", `${box.left - listBox.left - 3.2}px`);
      list.style.setProperty("--segment-indicator-width", `${box.width}px`);
    };
    place();
    const observer = new ResizeObserver(place);
    observer.observe(list);
    for (const child of list.children) observer.observe(child);
    return () => observer.disconnect();
  }, [activeIndex, options.length, compact]);

  return (
    <div
      ref={listRef}
      className={`segment-control${compact ? " segment-control--compact" : ""}`}
      role="radiogroup"
      aria-label={label}
    >
      <motion.span
        className="segment-indicator"
        aria-hidden="true"
        initial={false}
        animate={reduceMotion ? undefined : { opacity: 1 }}
      />
      {options.map((option) => {
        const isActive = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={isActive}
            name={name}
            className={`segment-button${isActive ? " is-active" : ""}`}
            onClick={() => onChange(option.value)}
          >
            {option.icon ? <option.icon size={16} aria-hidden="true" /> : null}
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

/**
 * StatusBadge — one badge component for every status colour (section 16).
 * Tone maps to the shared status tokens; callers never hard-code colours.
 */
export function StatusBadge({ tone = "neutral", children, icon: Icon, className = "" }) {
  return (
    <span className={`badge badge--${tone}${className ? ` ${className}` : ""}`}>
      {Icon ? <Icon size={12} aria-hidden="true" /> : null}
      {children}
    </span>
  );
}