import React, { useEffect } from 'react';
import { Animated, View, useAnimatedValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { CircleDashed, MessageCircle, Phone, Settings, type LucideIcon } from 'lucide-react-native';
import { useChatLock } from '@/lib/chatLock';
import { liveStatusItems } from '@/lib/statusQueue';
import { nowMs } from '@/lib/time';
import { useApp } from '@/store/AppStore';
import { isUnread } from '@/store/reducer';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Badge } from './Badge';
import { PressableScale } from './Motion';
import { statusSeen } from './screenLogic';
import { t, type TKey } from '@/i18n';

const TABS: Record<string, { label: TKey; icon: LucideIcon }> = {
  chats: { label: 'common.chats', icon: MessageCircle },
  updates: { label: 'common.updates', icon: CircleDashed },
  calls: { label: 'common.calls', icon: Phone },
  settings: { label: 'common.settings', icon: Settings },
};

/** Minimal shape of the props the tab navigator hands to a custom tab bar. */
export interface TabBarLikeProps {
  state: { index: number; routes: { key: string; name: string }[] };
  navigateToTab: (routeKey: string) => void;
}

function TabItem({ name, active, onPress, badge, dot }: { name: string; active: boolean; onPress: () => void; badge?: number; dot?: boolean }) {
  const tab = TABS[name];
  const a = useAnimatedValue(active ? 1 : 0);
  useEffect(() => {
    Animated.spring(a, { toValue: active ? 1 : 0, useNativeDriver: true, speed: 20, bounciness: active ? 8 : 0 }).start();
  }, [active, a]);
  const Icon = tab.icon;
  const label = t(tab.label);
  return (
    <PressableScale
      onPress={onPress}
      scaleTo={0.9}
      accessibilityRole="tab"
      accessibilityState={{ selected: active }}
      accessibilityLabel={badge ? t('tabs.tabUnread', { label, count: badge }) : label}
      style={{ alignItems: 'center', gap: 4 }}
    >
      <View style={{ width: 64, height: 32, alignItems: 'center', justifyContent: 'center' }}>
        {/* animated pill indicator */}
        <Animated.View
          style={{
            position: 'absolute', width: 64, height: 32, borderRadius: 16, backgroundColor: colors.accent,
            opacity: a, transform: [{ scaleX: a.interpolate({ inputRange: [0, 1], outputRange: [0.4, 1] }) }],
          }}
        />
        <Icon size={22} color={active ? colors.white : colors.textSecondary} />
        {badge ? (
          <Badge count={badge} inverted={active} style={{ position: 'absolute', top: -6, right: 6, height: 18, minWidth: 18, borderWidth: 2, borderColor: colors.surface }} />
        ) : null}
        {dot ? (
          <View style={{ position: 'absolute', top: 2, right: 16, width: 8, height: 8, borderRadius: 4, backgroundColor: active ? colors.white : colors.accentText, borderWidth: 1.5, borderColor: active ? colors.accent : colors.surface }} />
        ) : null}
      </View>
      <AppText style={{ fontFamily: active ? fonts.semibold : fonts.medium, fontSize: 11.5 }} color={active ? colors.text : colors.textSecondary}>
        {label}
      </AppText>
    </PressableScale>
  );
}

/** Custom bottom navigation: the active tab gets an animated maroon pill. */
export function BottomNav({ state, navigateToTab }: TabBarLikeProps) {
  const insets = useSafeAreaInsets();
  const { state: s } = useApp();
  const { locked } = useChatLock();
  // locked chats stay out of the count (like the Unread pill): a badge must not hint at them
  const unreadChats = s.chats.filter((c) => isUnread(c) && !c.archived && !locked.has(c.id)).length;
  const freshStatus = s.statuses.some((st) => {
    if (s.mutedStatus.includes(st.personId)) return false;
    // same rule as the Updates tab: update by update, and only those still within 24 hours
    const items = liveStatusItems(st.items, nowMs());
    return !(items && !items.length) && !statusSeen({ ...st, items }, s.viewedStatus);
  });
  const updatesDot = freshStatus || s.unseenReactions > 0;

  return (
    <View
      style={{
        flexDirection: 'row', backgroundColor: colors.surface, borderTopWidth: 1, borderTopColor: colors.border,
        paddingTop: 10, paddingBottom: Math.max(insets.bottom, 10) + 4,
      }}
    >
      {state.routes.map((route, i) =>
        TABS[route.name] ? (
          <View key={route.key} style={{ flex: 1, alignItems: 'center' }}>
            <TabItem
              name={route.name}
              active={state.index === i}
              onPress={() => navigateToTab(route.key)}
              badge={route.name === 'chats' && unreadChats > 0 ? unreadChats : undefined}
              dot={route.name === 'updates' && updatesDot}
            />
          </View>
        ) : null,
      )}
    </View>
  );
}
