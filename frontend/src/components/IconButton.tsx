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

/** 40×40 round touch target with a Lucide icon. `label` is required for accessibility. */
export function IconButton({ icon: Icon, onPress, color = colors.text, size = 22, box = 42, bg, label, style, strokeWidth = 2 }: IconButtonProps) {
  return (
    <Pressable
      onPress={onPress}
      accessibilityRole="button"
      accessibilityLabel={label}
      hitSlop={4}
      android_ripple={{ color: 'rgba(255,255,255,0.12)', borderless: true, radius: box / 2 }}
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
