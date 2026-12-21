import React from 'react';
import { View, type StyleProp, type ViewStyle } from 'react-native';
import type { LucideIcon } from 'lucide-react-native';
import { AppText } from './AppText';
import { colors } from '@/theme';

/**
 * Small centered "icon + one line" notice at the foot of a list (e.g. the E2EE lock, the 24h status
 * clock). The text is kept to one line (shrinking slightly on narrow phones) so it is only as wide as
 * its words: the icon then sits right beside it and the pair centres as one unit. A wrapping <Text>
 * would stretch to the full row width and leave the icon stranded at the left edge.
 */
export function FooterNotice({ icon: Icon, text, style }: { icon: LucideIcon; text: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ alignItems: 'center', paddingHorizontal: 24 }, style]}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, maxWidth: '100%' }} accessible accessibilityLabel={text}>
        <Icon size={12} color={colors.textSecondary} />
        <AppText
          variant="caption"
          color={colors.textSecondary}
          numberOfLines={1}
          adjustsFontSizeToFit
          minimumFontScale={0.8}
          style={{ fontSize: 12, lineHeight: 16, flexShrink: 1 }}
        >
          {text}
        </AppText>
      </View>
    </View>
  );
}
