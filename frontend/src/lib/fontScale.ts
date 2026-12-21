import { useSyncExternalStore } from 'react';
import { chatSettings, FONT_SCALE } from '@/lib/chatSettings';

export { scaleFont } from './fontScaleCore';

const current = () => FONT_SCALE[chatSettings.get().fontSize] ?? 1;

/** The multiplier for the chosen font size (Small 0.87 · Medium 1 · Large 1.2); re-renders on change. */
export function useFontScale(): number {
  return useSyncExternalStore(chatSettings.subscribe, current);
}
