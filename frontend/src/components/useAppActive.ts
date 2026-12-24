import { useSyncExternalStore } from 'react';
import { AppState } from 'react-native';

const subscribe = (fn: () => void) => {
  const sub = AppState.addEventListener('change', fn);
  return () => sub.remove();
};
/** Is the app in the foreground? (redraws when that changes) */
export const useAppActive = () => useSyncExternalStore(subscribe, () => AppState.currentState === 'active');
