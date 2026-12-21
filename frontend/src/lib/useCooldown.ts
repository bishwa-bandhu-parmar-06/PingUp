import { useEffect, useState } from 'react';

/** Seconds-left countdown for "Resend code" buttons. `start(n)` (re)starts it. */
export function useCooldown() {
  const [left, setLeft] = useState(0);
  useEffect(() => {
    if (left <= 0) return;
    const t = setTimeout(() => setLeft((s) => Math.max(0, s - 1)), 1000);
    return () => clearTimeout(t);
  }, [left]);
  return { left, start: (seconds: number) => setLeft(Math.max(0, Math.round(seconds))) };
}
