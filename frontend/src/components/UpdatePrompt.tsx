import React, { useEffect, useState } from 'react';
import { Modal, ScrollView, View } from 'react-native';
import { usePathname } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { Logo } from '@/components/Logo';
import { ConfirmDialog } from '@/components/Sheets';
import { useAppLock } from '@/lib/appLock';
import { APP_VERSION, appUpdate, useAppUpdate } from '@/lib/appUpdate';
import { useGroupCall } from '@/lib/groupCall';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors } from '@/theme';

/** "Update available" (can wait; shown on Chats only, so it never interrupts anything) and "Update required" (this
 *  version is no longer allowed; covers the app until it's updated). Neither shows over App lock or during a call. */
export function UpdatePrompt() {
  const { status, info, offer, play } = useAppUpdate();
  /** "Later" on Restart: asked again next time the app opens */
  const [restartLater, setRestartLater] = useState(false);
  const { state, toast } = useApp();
  const { ready, locked, covered } = useAppLock();
  const group = useGroupCall();
  const pathname = usePathname();
  useEffect(() => appUpdate.start(), []);

  const inCall = !!state.activeCall || !!state.incomingCall || !!group.room || !!group.incoming;
  const clear = ready && !locked && !covered && !inCall;
  const canOffer = clear && offer && pathname === '/chats' && !state.needsConsent && !state.needsMobileSetup;
  const update = async () => {
    if (!(await appUpdate.open())) toast(t('onboarding.openPlayFailed'));
    else if (appUpdate.get().play === 'downloading') toast(t('onboarding.downloadingUpdate'));
  };

  return (
    <>
      <ConfirmDialog
        visible={canOffer}
        title={t('onboarding.updateAvailable')}
        message={`${t('onboarding.updateReady', { latest: info?.latest ?? '', current: APP_VERSION })}${info?.notes ? `\n\n${t('onboarding.whatsNew', { notes: info.notes })}` : ''}`}
        confirmLabel={t('onboarding.update')}
        cancelLabel={t('onboarding.later')}
        destructive={false}
        onConfirm={() => { void update(); appUpdate.later(); }}
        onCancel={appUpdate.later}
      />
      <ConfirmDialog
        visible={clear && play === 'downloaded' && status !== 'required' && !restartLater}
        title={t('onboarding.updateDownloaded')}
        message={t('onboarding.restartToFinish')}
        confirmLabel={t('onboarding.restart')}
        cancelLabel={t('onboarding.later')}
        destructive={false}
        onConfirm={appUpdate.restart}
        onCancel={() => setRestartLater(true)}
      />
      <Modal visible={clear && status === 'required'} animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => {}}>
        <UpdateRequired latest={info?.latest ?? null} notes={info?.notes ?? null} />
      </Modal>
    </>
  );
}

function UpdateRequired({ latest, notes }: { latest: string | null; notes: string | null }) {
  const insets = useSafeAreaInsets();
  const [failed, setFailed] = React.useState(false);
  return (
    <View style={{ flex: 1, backgroundColor: colors.bg, paddingTop: insets.top, paddingBottom: insets.bottom + 24, paddingHorizontal: 28 }}>
      <ScrollView contentContainerStyle={{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', gap: 14, paddingVertical: 24 }}>
        <Logo size={64} />
        <AppText variant="title" style={{ marginTop: 10, textAlign: 'center' }}>{t('onboarding.updateRequiredTitle')}</AppText>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 22 }}>
          {t('onboarding.updateRequiredBody', { current: APP_VERSION, latest: latest ?? t('onboarding.latestVersion') })}
        </AppText>
        {notes ? <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 22 }}>{t('onboarding.whatsNew', { notes })}</AppText> : null}
      </ScrollView>
      {failed ? <AppText color={colors.danger} style={{ textAlign: 'center', marginBottom: 12 }}>{t('onboarding.openPlayFailed')}</AppText> : null}
      <Button title={t('onboarding.update')} onPress={() => void appUpdate.open().then((ok) => setFailed(!ok))} />
    </View>
  );
}
