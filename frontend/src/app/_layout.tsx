// first: reads the saved app theme and fills the colour tokens before anything renders
import { ThemeRefresh, useAppTheme } from '@/lib/appTheme';
import React, { useEffect } from 'react';
import { View } from 'react-native';
import { router, Stack } from 'expo-router';
import { StatusBar } from 'expo-status-bar';
import * as SplashScreen from 'expo-splash-screen';
import { useFonts } from 'expo-font';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { SafeAreaProvider } from 'react-native-safe-area-context';
// Per-weight imports so only the 7 fonts we use are bundled (not every weight + italics).
import { Montserrat_600SemiBold } from '@expo-google-fonts/montserrat/600SemiBold';
import { Montserrat_700Bold } from '@expo-google-fonts/montserrat/700Bold';
import { Montserrat_800ExtraBold } from '@expo-google-fonts/montserrat/800ExtraBold';
import { Inter_400Regular } from '@expo-google-fonts/inter/400Regular';
import { Inter_500Medium } from '@expo-google-fonts/inter/500Medium';
import { Inter_600SemiBold } from '@expo-google-fonts/inter/600SemiBold';
import { Inter_700Bold } from '@expo-google-fonts/inter/700Bold';
import { ActiveCallBanner, ConsentWatcher, IncomingCallWatcher, MobileSetupWatcher, NotificationBanner, PermissionsWatcher } from '@/components/Banners';
import { AppLockOverlay } from '@/components/AppLockOverlay';
import { BackupPrompts } from '@/components/BackupPrompts';
import { Toast } from '@/components/Feedback';
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { api, onSessionEnded } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { CallMediaHost } from '@/components/CallMediaHost';
import { GroupCallHost } from '@/components/GroupCallHost';
import { appLock, startAppLock } from '@/lib/appLock';
import { installCrashLogging } from '@/lib/storage/expo';
import { installSecureRandom } from '@/lib/e2ee/device';
import { resetMyAccount } from '@/lib/myAccount';
import { chatDrafts } from '@/lib/chatExtras';
import { onCallEventAlarmTap } from '@/lib/callEventAlarms';
import { AppProvider } from '@/store/AppStore';
import '@/lib/netUsage';
import '@/lib/callSilence';
import { colors } from '@/theme';

SplashScreen.preventAutoHideAsync();
installCrashLogging();
// every encryption key, IV and nonce comes from the platform's secure random generator
installSecureRandom();
// App lock (4-digit PIN): reads the keystore now so a cold start is covered before any chat shows
startAppLock();

export default function RootLayout() {
  const theme = useAppTheme();
  const [loaded, error] = useFonts({
    Montserrat_600SemiBold, Montserrat_700Bold, Montserrat_800ExtraBold,
    Inter_400Regular, Inter_500Medium, Inter_600SemiBold, Inter_700Bold,
  });

  useEffect(() => {
    if (loaded || error) SplashScreen.hideAsync();
  }, [loaded, error]);

  // Sessions never expire on their own; only the server ending one (logout on this device, password
  // reset, stolen-token reuse) sends the user back to Log in.
  useEffect(() => onSessionEnded((reason) => {
    disconnectSocket();
    resetMyAccount();
    chatDrafts.clear();
    // any session end forgets the App lock PIN: the next sign-in may be a different account, which
    // must not inherit this PIN (Forgot PIN → log out → sign back in still works the same)
    void appLock.reset();
    // the Login screen explains why (e.g. "signed in on another device" — single-device login)
    if (reason !== 'logged_out') router.replace({ pathname: '/login', params: { ended: reason } });
  }), []);

  // a tapped scheduled-call reminder opens its event (only when signed in; otherwise the splash decides)
  useEffect(() => onCallEventAlarmTap((eventId) => {
    void api.hasSession().then((ok) => { if (ok) router.push(`/event/${eventId}`); }, () => {});
  }), []);

  if (!loaded && !error) return null;

  return (
    <GestureHandlerRootView style={{ flex: 1, backgroundColor: colors.bg }}>
      <SafeAreaProvider>
        <AppProvider>
          <StatusBar style={theme.mode === 'dark' ? 'light' : 'dark'} />
          <View style={{ flex: 1, backgroundColor: colors.bg }}>
            <Stack
              screenOptions={{ headerShown: false, contentStyle: { backgroundColor: colors.bg }, animation: 'slide_from_right' }}
              // App theme change: every open screen redraws in the new colours, history kept ((tabs) refreshes its own tabs)
              screenLayout={({ route, children }) => (route.name === '(tabs)' ? children : <ThemeRefresh>{children}</ThemeRefresh>)}
            >
              <Stack.Screen name="index" options={{ animation: 'fade' }} />
              <Stack.Screen name="(tabs)" options={{ animation: 'fade' }} />
              <Stack.Screen name="status/[id]" options={{ animation: 'fade' }} />
              <Stack.Screen name="my-status" options={{ animation: 'fade' }} />
              <Stack.Screen name="new-status" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="call/voice" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="call/video" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="call/group" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="call/incoming" options={{ animation: 'fade_from_bottom', gestureEnabled: false }} />
              <Stack.Screen name="new-chat" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="forward" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="media-viewer" options={{ animation: 'fade' }} />
              <Stack.Screen name="avatar-crop" options={{ animation: 'fade' }} />
              <Stack.Screen name="camera" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="new-list" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="reorder-lists" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="profile-qr" />
              <Stack.Screen name="send-to" options={{ animation: 'fade' }} />
              <Stack.Screen name="new-contact" />
              <Stack.Screen name="new-group" />
              <Stack.Screen name="group-permissions" />
              <Stack.Screen name="group-permission" />
              <Stack.Screen name="group-edit" />
              <Stack.Screen name="group-qr" />
              <Stack.Screen name="g/[code]" />
              <Stack.Screen name="new-call" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="keypad" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="call-link" />
              <Stack.Screen name="l/[code]" />
              <Stack.Screen name="schedule-call" />
              <Stack.Screen name="events" />
              <Stack.Screen name="event/[id]" />
              <Stack.Screen name="event-privacy" />
              <Stack.Screen name="favourites" />
              <Stack.Screen name="favourites-add" options={{ animation: 'slide_from_bottom' }} />
              <Stack.Screen name="permissions" options={{ animation: 'fade_from_bottom' }} />
              <Stack.Screen name="video-preview" options={{ animation: 'fade' }} />
              <Stack.Screen name="complete-profile" options={{ animation: 'fade', gestureEnabled: false }} />
              <Stack.Screen name="verify-email" options={{ animation: 'fade' }} />
              <Stack.Screen name="consent" options={{ animation: 'fade', gestureEnabled: false }} />
              <Stack.Screen name="app-lock" options={{ animation: 'fade' }} />
              <Stack.Screen name="chat-unlock" options={{ animation: 'fade' }} />
            </Stack>
            <ActiveCallBanner />
            <IncomingCallWatcher />
            <ConsentWatcher />
            <MobileSetupWatcher />
            <PermissionsWatcher />
            <NotificationBanner />
            <BackupPrompts />
            <UpdatePrompt />
            <Toast />
            <CallMediaHost />
            <GroupCallHost />
            {/* last: above every screen, banner and toast */}
            <AppLockOverlay />
          </View>
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
