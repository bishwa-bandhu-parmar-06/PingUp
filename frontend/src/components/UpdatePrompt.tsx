import React, { useEffect } from 'react';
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
import { colors } from '@/theme';

const OPEN_FAILED = 'Couldn’t open Google Play. Search for PingUp there to update.';

/** "Update available" (can wait; shown on Chats only, so it never interrupts anything) and "Update required" (this
 *  version is no longer allowed; covers the app until it's updated). Neither shows over App lock or during a call. */
export function UpdatePrompt() {
  const { status, info, offer } = useAppUpdate();
  const { state, toast } = useApp();
  const { ready, locked, covered } = useAppLock();
  const group = useGroupCall();
  const pathname = usePathname();
  useEffect(() => appUpdate.start(), []);

  const inCall = !!state.activeCall || !!state.incomingCall || !!group.room || !!group.incoming;
  const clear = ready && !locked && !covered && !inCall;
  const canOffer = clear && offer && pathname === '/chats' && !state.needsConsent && !state.needsMobileSetup;
  const update = async () => { if (!(await appUpdate.open())) toast(OPEN_FAILED); };

  return (
    <>
      <ConfirmDialog
        visible={canOffer}
        title="Update available"
        message={`PingUp ${info?.latest ?? ''} is ready to install. You have ${APP_VERSION}.${info?.notes ? `\n\nWhat’s new: ${info.notes}` : ''}`}
        confirmLabel="Update"
        cancelLabel="Later"
        destructive={false}
        onConfirm={() => { void update(); appUpdate.later(); }}
        onCancel={appUpdate.later}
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
        <AppText variant="title" style={{ marginTop: 10, textAlign: 'center' }}>Update PingUp to continue</AppText>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 22 }}>
          {`Version ${APP_VERSION} no longer works. Install ${latest ?? 'the latest version'} from Google Play. Your chats stay on this phone.`}
        </AppText>
        {notes ? <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 22 }}>{`What’s new: ${notes}`}</AppText> : null}
      </ScrollView>
      {failed ? <AppText color={colors.danger} style={{ textAlign: 'center', marginBottom: 12 }}>{OPEN_FAILED}</AppText> : null}
      <Button title="Update" onPress={() => void appUpdate.open().then((ok) => setFailed(!ok))} />
    </View>
  );
}
