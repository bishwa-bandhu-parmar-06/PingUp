import { useEffect, useRef, useState } from 'react';
import { AppState } from 'react-native';
import { getPerson, savedNameOf } from '@/data/people';
import { useAppLock } from '@/lib/appLock';
import { chatLock, useChatLock } from '@/lib/chatLock';
import { homeWidget, widgetPusher } from '@/lib/widget';
import { nativeNotify } from '@/lib/nativeNotify';
import { badgeCounts } from '@/lib/bg/noticeCore';
import { buildNameMap, NAMES_PREF } from '@/lib/bg/namesCore';
import { nativeReads } from '@/lib/bg/readsCore';
import { getCatalog, log } from '@/lib/storage/expo';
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
  // back in the app: overwrite counts a push raised while Vaanio was closed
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
  // launcher badge: native counts pushes while Vaanio is closed; the app's real unread counts replace them
  useEffect(() => {
    if (!callControls.sessionChecked || (signedIn && !chatLock.readyFor(callControls.myId))) return;
    // chats marked read on a notification stay at 0 until this state shows them read (no old count back)
    const t = setTimeout(() => {
      const now = Date.now();
      nativeNotify.setBadgeCounts(nativeReads.apply(badgeCounts(state.chats, lock.locked, now, signedIn), state.chats, now));
    }, 800);
    return () => clearTimeout(t);
  }, [state.chats, lock, signedIn, opened, callControls.sessionChecked, callControls.myId]);
  // background notifications use the names shown here (phonebook first); kept on this phone only
  const savedNames = useRef('');
  useEffect(() => {
    if (!callControls.sessionChecked) return;
    const t = setTimeout(() => {
      const json = signedIn && callControls.myId
        ? JSON.stringify(buildNameMap(callControls.myId, state.chats, (c) => savedNameOf(c.avatarId) ?? c.title, savedNameOf))
        : '';
      if (json === savedNames.current) return;
      savedNames.current = json;
      void getCatalog().setPref(NAMES_PREF, json).catch((e) => log.warn('bg_names_save_failed', { err: e }));
    }, 2_000);
    return () => clearTimeout(t);
  }, [state.chats, signedIn, callControls.sessionChecked, callControls.myId]);
  return null;
}
