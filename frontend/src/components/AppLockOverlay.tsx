import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { router, usePathname } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/AppText';
import { Logo, Wordmark } from '@/components/Logo';
import { PinPad } from '@/components/PinPad';
import { ConfirmDialog } from '@/components/Sheets';
import { appLock, useAppLock } from '@/lib/appLock';
import { callMayShowOverLock } from '@/lib/appLockCore';
import { useGroupCall } from '@/lib/groupCall';
import { usePinCheck } from '@/lib/usePinCheck';
import { auth, isApiConfigured } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { colors, fonts, gradients } from '@/theme';

/**
 * App lock, at the root of the app (above every screen, sheet and banner): a 4-digit PIN pad whenever
 * PingUp is locked, and a plain cover while it's in the background (app switcher) or still reading
 * whether App lock is on. It's an overlay, not a route, so the screen underneath (a half-written
 * message, a picked photo) is exactly as it was after unlocking.
 *
 * A ringing or answered call is never blocked: the pad steps aside on the call screen and comes back
 * as soon as that screen is left — the app stays locked throughout.
 */
export function AppLockOverlay() {
  const { ready, locked, covered } = useAppLock();
  const pathname = usePathname();
  const { state } = useApp();
  const group = useGroupCall();
  const callUp = callMayShowOverLock(pathname, {
    incoming: !!state.incomingCall || !!group.incoming,
    active: !!state.activeCall || !!group.room,
  });
  const showPad = locked && !callUp;
  return (
    <>
      {!ready || (covered && !showPad) ? (
        <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg, alignItems: 'center', justifyContent: 'center' }]} pointerEvents="auto">
          <Logo size={64} />
        </View>
      ) : null}
      <Modal
        visible={showPad}
        animationType="fade"
        statusBarTranslucent
        navigationBarTranslucent
        // the hardware back button doesn't get past the lock
        onRequestClose={() => {}}
      >
        {showPad ? <LockScreen /> : null}
      </Modal>
    </>
  );
}

function LockScreen() {
  const insets = useSafeAreaInsets();
  const { locked: coolingDown, attempt, error } = usePinCheck(appLock.unlock);
  const [forgot, setForgot] = useState(false);

  /** Forgot PIN: log out on this phone (which forgets the PIN); signing back in needs the account, not the PIN. */
  const logOut = async () => {
    setForgot(false);
    disconnectSocket();
    if (isApiConfigured) await auth.logout().catch(() => {});
    router.replace('/login');
    await appLock.reset();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={gradients.glow} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.55 }} style={StyleSheet.absoluteFill} />
      <View style={{ flex: 1, alignItems: 'center', paddingTop: insets.top + 48, paddingHorizontal: 28 }}>
        <Logo size={60} />
        <View style={{ marginTop: 14, marginBottom: 30 }}><Wordmark size={22} /></View>
        <PinPad
          title="Enter your 4-digit PIN"
          message="PingUp is locked"
          error={error}
          disabled={coolingDown}
          onComplete={attempt}
        />
      </View>
      <Pressable
        onPress={() => setForgot(true)}
        accessibilityRole="button"
        hitSlop={10}
        style={{ alignSelf: 'center', paddingTop: 12, paddingBottom: insets.bottom + 28 }}
      >
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.accentText}>Forgot PIN?</AppText>
      </Pressable>
      <ConfirmDialog
        visible={forgot}
        title="Forgot your PIN?"
        message={'To reset App lock, log out of PingUp on this phone. Sign back in with your password, an email code or Google, then set a new PIN in Settings › Privacy › App lock.\n\nYour chats stay on this phone and come back when you sign in.'}
        confirmLabel="Log out"
        onConfirm={() => void logOut()}
        onCancel={() => setForgot(false)}
      />
    </View>
  );
}
