import { useCallback, useEffect, useState } from 'react';

/** Whether this update's file is still loading: its time on screen starts only after. After `giveUpMs` it counts as
 *  loaded, so a file that never comes can't hold the viewer for good. */
export function useStatusLoading(key: string | undefined, needed: boolean, giveUpMs = 30_000): [boolean, (loading: boolean) => void] {
  const [readyKey, setReadyKey] = useState<string | null>(null);
  const loading = needed && !!key && readyKey !== key;
  useEffect(() => {
    if (!loading || !key) return;
    const timer = setTimeout(() => setReadyKey(key), giveUpMs);
    return () => clearTimeout(timer);
  }, [loading, key, giveUpMs]);
  const onLoading = useCallback((l: boolean) => { if (key) setReadyKey((cur) => (l ? (cur === key ? null : cur) : key)); }, [key]);
  return [loading, onLoading];
}
