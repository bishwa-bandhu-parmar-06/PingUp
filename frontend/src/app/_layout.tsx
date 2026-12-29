// first: the app language, then the saved app theme (colour tokens) before anything renders
import '@/lib/appLanguage';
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
import { CallMiniWindow } from '@/components/CallMiniWindow';
import { ActiveCallBanner, ConsentWatcher, IncomingCallWatcher, MobileSetupWatcher, NotificationBanner, PermissionsWatcher } from '@/components/Banners';
import { AppLockOverlay } from '@/components/AppLockOverlay';
import { BackupPrompts } from '@/components/BackupPrompts';
import { Toast } from '@/components/Feedback';
import { goToLogin } from '@/components/leaveGuard';
import { UpdatePrompt } from '@/components/UpdatePrompt';
import { PipHidden } from '@/components/PipHidden';
import { api, onSessionEnded } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { CallMediaHost } from '@/components/CallMediaHost';
import { CallWaiting } from '@/components/CallWaiting';
import { CallFeaturesHost } from '@/components/CallFeaturesHost';
import { GroupCallHost } from '@/components/GroupCallHost';
import { CallTelecomHost } from '@/components/CallTelecomHost';
import { AppShortcutsHost } from '@/components/AppShortcutsHost';
import { DriveBackupHost } from '@/components/DriveBackupHost';
import { ShareIntentHost } from '@/components/ShareIntentHost';
import { TwoStepReminderHost } from '@/components/TwoStepReminderHost';
import { WidgetHost } from '@/components/WidgetHost';
import { forgetDrive } from '@/lib/backup/drive';
import { takeSessionOwner } from '@/lib/sessionOwner';
import { clearCooldowns } from '@/lib/useCooldown';
import { shareIntake } from '@/lib/share/shareIntake';
import { clearReminder } from '@/lib/twoStep';
import { homeWidget } from '@/lib/widget';
import { nativeNotify } from '@/lib/nativeNotify';
import { sendCrashReportsSoon } from '@/lib/crashSend';
import { crashAutoSend } from '@/lib/crashUpload';
import { appLock, startAppLock } from '@/lib/appLock';
import { CrashScreen } from '@/components/CrashScreen';
import { installCrashLogging } from '@/lib/storage/expo';
import { installSecureRandom } from '@/lib/e2ee/device';
import { resetMyAccount } from '@/lib/myAccount';
import { privacy } from '@/lib/privacySettings';
import { chatDrafts, chatFocus } from '@/lib/chatExtras';
import { onCallEventAlarmTap } from '@/lib/callEventAlarms';
import { onMessageReminderTap } from '@/lib/messageReminders';
import { AppProvider } from '@/store/AppStore';
import '@/lib/netUsage';
import '@/lib/callSilence';
import { colors } from '@/theme';
import { useOrientationPolicy } from '@/lib/splitChat';

SplashScreen.preventAutoHideAsync();
installCrashLogging();
// every encryption key, IV and nonce comes from the platform's secure random generator
installSecureRandom();
// App lock (4-digit PIN): reads the keystore now so a cold start is covered before any chat shows
startAppLock();

export { CrashScreen as ErrorBoundary };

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
    privacy.reset();
    chatDrafts.clear();
    // long-press chat shortcuts belong to this account
    nativeNotify.clearChatShortcuts();
    // so are the home-screen widget, shared files waiting to be sent, the Drive link and the two-step reminder
    void homeWidget.clear();
    void shareIntake.clearAll();
    // resend-code countdowns must not carry over to the next account
    clearCooldowns();
    const owner = takeSessionOwner();
    if (owner) { void forgetDrive(owner); void clearReminder(owner); }
    // crash-report opt-in and its queue belong to this person too
    crashAutoSend.set(false);
    // any session end forgets the App lock PIN: the next sign-in may be a different account, which
    // must not inherit this PIN (Forgot PIN → log out → sign back in still works the same)
    void appLock.reset();
    // the Login screen explains why (e.g. "signed in on another device" — single-device login)
    if (reason !== 'logged_out') goToLogin(reason);
  }), []);

  // opt-in crash reports from the last run, once the app has settled
  useEffect(() => sendCrashReportsSoon(20_000), []);
  // phones stay portrait; tablets and unfolded foldables rotate
  useOrientationPolicy();

  // a tapped scheduled-call reminder opens its event (only when signed in; otherwise the splash decides)
  useEffect(() => onCallEventAlarmTap((eventId) => {
    void api.hasSession().then((ok) => { if (ok) router.push(`/event/${eventId}`); }, () => {});
  }), []);
  // a message reminder opens its chat at that message (a locked chat asks to unlock first)
  useEffect(() => onMessageReminderTap((chatId, messageId) => {
    void api.hasSession().then((ok) => {
      if (!ok) return;
      chatFocus.request(chatId, messageId);
      // reminder=1: the chat screen toasts and goes back when this chat no longer exists
      router.push({ pathname: '/chat/[id]', params: { id: chatId, reminder: '1' } });
    }, () => {});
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
              <Stack.Screen name="u/[username]" />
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
            <CallMiniWindow />
            <ActiveCallBanner />
            <IncomingCallWatcher />
            <CallWaiting />
            <ConsentWatcher />
            <MobileSetupWatcher />
            <PermissionsWatcher />
            <NotificationBanner />
            <BackupPrompts />
            <PipHidden>
              <UpdatePrompt />
              <Toast />
            </PipHidden>
            <CallMediaHost />
            <CallFeaturesHost />
            <GroupCallHost />
            <CallTelecomHost />
            <AppShortcutsHost />
            <WidgetHost />
            <ShareIntentHost />
            <DriveBackupHost />
            <TwoStepReminderHost />
            {/* last: above every screen, banner and toast */}
            <AppLockOverlay />
          </View>
        </AppProvider>
      </SafeAreaProvider>
    </GestureHandlerRootView>
  );
}
