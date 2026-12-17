import { motion } from "motion/react";
import { MotionNumberFlow } from "./MotionNumberFlow.jsx";

export default function QuantityStepper({ value, onMinus, onPlus, plusDisabled, minusDisabled, label = "", reducedMotion = false }) {
  return (
    <div className="stepper" role="group" aria-label={`Quantity${label}`}>
      <motion.button
        onClick={onMinus}
        disabled={minusDisabled}
        aria-label={`Decrease quantity${label}`}
        aria-disabled={minusDisabled}
        whileTap={reducedMotion ? undefined : { scale: 0.9 }}
      >
        −
      </motion.button>
      <motion.output
        aria-live="polite"
        key={value}
        initial={{ scale: 1 }}
        animate={reducedMotion ? { scale: 1 } : { scale: [1, 1.35, 1] }}
        transition={{ duration: 0.15 }}
      >
        <MotionNumberFlow value={value} />
      </motion.output>
      <motion.button
        onClick={onPlus}
        disabled={plusDisabled}
        aria-label={`Increase quantity${label}`}
        aria-disabled={plusDisabled}
        whileTap={reducedMotion ? undefined : { scale: 0.9 }}
      >
        +
      </motion.button>
    </div>
  );
}
