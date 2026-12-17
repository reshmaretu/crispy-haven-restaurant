import { useEffect, useState } from "react";
import { clockTime } from "../../lib/format.js";

export default function Clock({ className = "" }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const timer = setInterval(() => setNow(new Date()), 1000);
    return () => clearInterval(timer);
  }, []);

  return <time className={className} dateTime={now.toISOString()}>{clockTime(now)}</time>;
}
