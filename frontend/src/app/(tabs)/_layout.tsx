import React, { useEffect } from 'react';
import { Tabs } from 'expo-router';
import { BottomNav } from '@/components/BottomNav';
import { ThemeRefresh, useAppTheme } from '@/lib/appTheme';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

let demoEventFired = false;

/** Bottom tabs: Chats · Updates · Calls · Settings, with the custom PingUp nav bar. */
export default function TabsLayout() {
  const { state, simulateStatusReaction } = useApp();
  const live = state.live;
  useAppTheme(); // redraw the tab bar and tabs when the app theme changes

  // Mock push event (Socket.io 'status:reaction' in the real app): once per session,
  // someone reacts to your status → in-app banner + "new" badge on Updates.
  useEffect(() => {
    if (demoEventFired || live) return; // demo only — the real app gets status:reaction from the server
    const t = setTimeout(() => {
      demoEventFired = true;
      simulateStatusReaction('meera', '😍');
    }, 12_000);
    return () => clearTimeout(t);
  }, [simulateStatusReaction, live]);

  return (
    <Tabs
      tabBar={(props) => <ThemeRefresh><BottomNav state={props.state} navigateToTab={props.navigateToTab} /></ThemeRefresh>}
      screenLayout={({ children }) => <ThemeRefresh>{children}</ThemeRefresh>}
      screenOptions={{ headerShown: false, sceneStyle: { backgroundColor: colors.bg }, animation: 'shift' }}
    >
      <Tabs.Screen name="chats" />
      <Tabs.Screen name="updates" />
      <Tabs.Screen name="calls" />
      <Tabs.Screen name="settings" />
    </Tabs>
  );
}
