import NumberFlow from "@number-flow/react";

/**
 * NumberFlow wrapper that respects the global motion toggle.
 * When `data-motion="off"` is set on <html> (motion toggle OFF), renders a static
 * formatted value instead of the animated NumberFlow so micro-animations stay off.
 */
export function MotionNumberFlow({ value, format, className }) {
  const motionOff = document.documentElement.dataset.motion === "off";
  if (motionOff) {
    if (format) {
      const formatter = new Intl.NumberFormat("en-PH", format);
      return <span className={className}>{formatter.format(value ?? 0)}</span>;
    }
    return <span className={className}>{value ?? 0}</span>;
  }
  return <NumberFlow value={value} format={format} className={className} />;
}
