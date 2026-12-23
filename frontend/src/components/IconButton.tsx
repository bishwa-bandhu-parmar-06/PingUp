import React from 'react';
import { Pressable, type StyleProp, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { colors } from '@/theme';

export interface IconButtonProps {
  icon: LucideIcon;
  onPress?: () => void;
  color?: string;
  size?: number;
  box?: number;
  bg?: string;
  label: string;
  style?: StyleProp<ViewStyle>;
  strokeWidth?: number;
}

/** Android's minimum touch target (dp). */
const MIN_TOUCH = 48;

/** Round touch target (42 dp by default) with a Lucide icon. `label` is required for accessibility. A smaller `box`
 *  (e.g. a 30 dp × in the composer) keeps its look but its hit area is grown to 48 dp. */
export function IconButton({ icon: Icon, onPress, color = colors.text, size = 22, box = 42, bg, label, style, strokeWidth = 2 }: IconButtonProps) {
  const slop = Math.max(4, Math.ceil((MIN_TOUCH - box) / 2));
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={slop}
      android_ripple={{ color: colors.ripple, borderless: true, radius: box / 2 }}
      style={({ pressed }) => [
        { width: box, height: box, borderRadius: box / 2, alignItems: 'center', justifyContent: 'center', backgroundColor: bg },
        pressed && { opacity: 0.7 },
        style,
      ]}
    >
      <Icon size={size} color={color} strokeWidth={strokeWidth} />
    </Pressable>
  );
}
