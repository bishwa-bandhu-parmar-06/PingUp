import React, { useState } from 'react';
import { Modal, Pressable, StyleSheet, View } from 'react-native';
import { usePathname } from 'expo-router';
import { LinearGradient } from 'expo-linear-gradient';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/AppText';
import { Logo, Wordmark } from '@/components/Logo';
import { PinPad } from '@/components/PinPad';
import { ConfirmDialog } from '@/components/Sheets';
import { appLock, useAppLock } from '@/lib/appLock';
import { callMayShowOverLock } from '@/lib/appLockCore';
import { usePip } from '@/lib/pip';
import { useGroupCall } from '@/lib/groupCall';
import { privacy } from '@/lib/privacySettings';
import { usePinCheck } from '@/lib/usePinCheck';
import { auth, isApiConfigured } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { goToLogin } from '@/components/leaveGuard';
import { t } from '@/i18n';
import { colors, fonts, gradients } from '@/theme';

/** App lock at the root of the app: the PIN pad while locked, a plain cover while in the background or loading. */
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
  // a video call in the PiP window counts as "in the background": keep showing the call, not the cover
  const inPip = usePip();
  return (
    <>
      {!ready || (covered && !showPad && !(inPip && callUp)) ? (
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
    // to Log in first, so no chat shows between the pad going away and the next screen
    goToLogin();
    await appLock.reset();
    // like Settings › Log out: this account's privacy choices don't carry over to the next sign-in
    privacy.reset();
  };

  return (
    <View style={{ flex: 1, backgroundColor: colors.bg }}>
      <LinearGradient colors={gradients.glow} start={{ x: 0.5, y: 0 }} end={{ x: 0.5, y: 0.55 }} style={StyleSheet.absoluteFill} />
      <View style={{ flex: 1, alignItems: 'center', paddingTop: insets.top + 48, paddingHorizontal: 28 }}>
        <Logo size={60} />
        <View style={{ marginTop: 14, marginBottom: 30 }}><Wordmark size={22} /></View>
        <PinPad
          title={t('auth.enterYourPin')}
          message={t('auth.pingupLocked')}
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
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 13.5 }} color={colors.accentText}>{t('auth.forgotPin')}</AppText>
      </Pressable>
      <ConfirmDialog
        visible={forgot}
        title={t('auth.forgotPinTitle')}
        message={t('auth.forgotPinBody')}
        confirmLabel={t('auth.logOut')}
        onConfirm={() => void logOut()}
        onCancel={() => setForgot(false)}
      />
    </View>
  );
}
