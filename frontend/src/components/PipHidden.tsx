import type { ReactNode } from 'react';
import { StyleSheet, View } from 'react-native';
import { usePip } from '@/lib/pip';

/** Overlays (toasts, prompts) never draw inside the picture-in-picture window; they stay mounted. */
export function PipHidden({ children }: { children: ReactNode }) {
  const inPip = usePip();
  return <View pointerEvents="box-none" style={[StyleSheet.absoluteFill, inPip ? styles.hidden : null]}>{children}</View>;
}
const styles = StyleSheet.create({ hidden: { display: 'none' } });
