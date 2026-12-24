import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { getPerson } from '@/data/people';
import { useAppLock } from '@/lib/appLock';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { homeWidget, widgetPusher } from '@/lib/widget';
import { buildWidgetSnapshot } from '@/lib/widgetCore';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';

/** Keeps the home-screen widget in step with unread counts, Chat lock and App lock (debounced). Logout clears it
 *  (see _layout's onSessionEnded). */
export function WidgetHost() {
  const { state, callControls } = useApp();
  const lock = useChatLock();
  const app = useAppLock();
  const signedIn = state.live && !!callControls.myId;
  // back in the app: overwrite counts a push raised while PingUp was closed
  const [opened, setOpened] = useState(0);
  useEffect(() => {
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') { widgetPusher.resync(); setOpened((n) => n + 1); } });
    return () => sub.remove();
  }, []);
  useEffect(() => {
    // until this account's locked chats are known, show nothing that could be locked
    // the stored session isn't read yet: an offline start must not blank the widget
    if (!homeWidget.available || !app.ready || !callControls.sessionChecked || (signedIn && !chatLock.readyFor(callControls.myId))) return;
    widgetPusher.update(buildWidgetSnapshot(state.chats, {
      locked: lock.locked,
      appLockOn: app.enabled,
      signedIn,
      nameOf: (c) => {
        const chat = state.chats.find((x) => x.id === c.id);
        if (!chat) return c.title;
        return chat.isSelf ? t('common.you') : chat.type === 'direct' ? getPerson(chat.avatarId).name : chat.title;
      },
    }));
  }, [state.chats, lock, app.ready, app.enabled, signedIn, opened, callControls.sessionChecked, callControls.myId]);
  return null;
}
