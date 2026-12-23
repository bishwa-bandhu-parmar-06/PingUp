import { useEffect } from 'react';
import { BackHandler } from 'react-native';

/** Android hardware back on a gate screen (Consent, Complete profile, Profile setup…). */
export function useOnboardingBack(enabled = true, onBack?: () => void) {
  useEffect(() => {
    if (!enabled) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => {
      if (onBack) onBack();
      else BackHandler.exitApp();
      return true;
    });
    return () => sub.remove();
  }, [enabled, onBack]);
}
