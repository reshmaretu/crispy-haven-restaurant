import { useEffect, useState } from "react";

const STORAGE_KEY = "crispy-haven-reduced-motion";

function prefersReducedMotion() {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

export function useReducedMotion() {
  const [reducedMotion, setReducedMotion] = useState(() => {
    if (typeof window === "undefined") return false;
    const stored = window.localStorage.getItem(STORAGE_KEY);
    return stored === null ? prefersReducedMotion() : stored === "true";
  });

  useEffect(() => {
    document.documentElement.classList.toggle("reduce-motion", reducedMotion);
    window.localStorage.setItem(STORAGE_KEY, String(reducedMotion));
  }, [reducedMotion]);

  return [reducedMotion, setReducedMotion];
}
