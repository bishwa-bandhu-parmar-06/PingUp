import { useEffect } from 'react';
import { nativeCall } from './nativeCall';

/** Video call screens: the phone's screen stays on while `on`, and as usual again when the screen closes. */
export function useKeepScreenOn(on: boolean) {
  useEffect(() => {
    if (!on) return;
    nativeCall.setKeepScreenOn(true);
    return () => nativeCall.setKeepScreenOn(false);
  }, [on]);
}
