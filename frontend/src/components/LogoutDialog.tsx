import React from 'react';
import { goToLogin } from '@/components/leaveGuard';
import { ChoiceDialog } from '@/components/Sheets';
import { wipeLocalData } from '@/lib/accountWipe';
import { appLock } from '@/lib/appLock';
import { privacy } from '@/lib/privacySettings';
import { api, auth, isApiConfigured } from '@/services/api';
import { disconnectSocket } from '@/services/socket';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

/** Log out of this phone; with `clear`, also delete everything PingUp keeps here (chat history, media, this
 *  account's chat backup). Revokes this device's refresh token on the server. */
export async function logOutThisPhone(clear: boolean, toast: (m: string) => void) {
  const myId = clear && isApiConfigured ? await api.currentUserId().catch(() => undefined) : undefined;
  disconnectSocket();
  if (isApiConfigured) await auth.logout().catch(() => {});
  if (clear) {
    const { failed } = await wipeLocalData(myId);
    toast(failed.length ? t('auth.loggedOutPartial') : t('auth.loggedOutCleared'));
  }
  // log out forgets this phone's App lock PIN (also done on the session-ended event when signed in)
  await appLock.reset();
  privacy.reset();
  goToLogin();
}

/** Chats stay on the phone (they come back on the next sign-in) unless "Log out and clear local data". */
export function LogoutDialog({ visible, onClose }: { visible: boolean; onClose: () => void }) {
  const { toast } = useApp();
  const logout = (clear: boolean) => {
    onClose();
    void logOutThisPhone(clear, toast);
  };
  return (
    <ChoiceDialog
      visible={visible}
      title={t('auth.logOutQ')}
      message={t('auth.logoutBody')}
      choices={[
        { label: t('auth.logOut'), onPress: () => logout(false) },
        { label: t('auth.logOutAndClear'), onPress: () => logout(true), danger: true },
      ]}
      onCancel={onClose}
    />
  );
}
