import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { UserX, WifiOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson, ME_ID } from '@/data/people';
import { nav } from '@/lib/nav';
import { parseProfileCode, profileCode } from '@/lib/profileLink';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** A profile link (<website>/u/<username> or pingup://u/<username>). Someone I already chat with opens at once;
 *  for anyone else it shows who it is, and a new chat starts only when you tap Message. */
export default function ProfileLink() {
  const raw = useLocalSearchParams<{ username?: string }>().username ?? '';
  const username = parseProfileCode(profileCode(raw));
  const app = useApp();
  const { state, toast } = app;
  const [found, setFound] = useState<{ id: string } | 'loading' | 'none' | 'error'>('loading');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const offline = state.live && !state.online;
  // the store changes identity with every update: read the latest without looking up again
  const latest = useRef(app);
  useEffect(() => { latest.current = app; }, [app]);

  useEffect(() => {
    if (!username || !state.live || offline) return;
    if (getPerson(ME_ID).username.toLowerCase() === username) { nav.replace('/profile'); return; }
    let off = false;
    void (async () => {
      try {
        const ids = await latest.current.searchUsers(`@${username}`);
        if (off) return;
        const id = ids.find((x) => getPerson(x).username.toLowerCase() === username);
        if (!id) return setFound('none');
        const chat = latest.current.state.chats.find((c) => c.type === 'direct' && c.avatarId === id);
        if (chat) nav.replace({ pathname: '/chat/[id]', params: { id: chat.id } });
        else setFound({ id });
      } catch {
        if (!off) setFound('error');
      }
    })();
    return () => { off = true; };
  }, [username, state.live, offline, attempt]);

  const retry = () => { setFound('loading'); setAttempt((n) => n + 1); };
  const message = async (id: string) => {
    if (busy) return;
    if (state.blocked.includes(id)) return toast(t('contacts.blockedUnblockChat', { name: getPerson(id).name }));
    setBusy(true);
    const chatId = await app.openChatWith(id).catch(() => null);
    setBusy(false);
    if (chatId) nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
    else toast(t('contacts.couldntOpenChat'));
  };

  const note = (title: string, sub: string) => (
    <>
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>{title}</AppText>
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{sub}</AppText>
    </>
  );
  const person = typeof found === 'object' ? getPerson(found.id) : null;

  return (
    <Screen>
      <Header title={t('contacts.profile')} />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 }}>
        {username && !state.live ? note(t('contacts.signInProfiles'), t('contacts.signInProfilesBody'))
          : !username || found === 'none' ? (
            <>
              <UserX size={44} color={colors.textSecondary} />
              {note(t('contacts.cantFind'), username ? t('contacts.noAccount', { username }) : t('contacts.linkInvalid'))}
            </>
          ) : typeof found === 'object' && person ? (
            <>
              <Avatar id={found.id} size={112} />
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }} numberOfLines={2}>{person.name}</AppText>
              <AppText color={colors.textSecondary}>@{person.username}</AppText>
              {person.about ? <AppText style={{ textAlign: 'center' }} numberOfLines={4}>{person.about}</AppText> : null}
              <Button title={busy ? t('contacts.opening') : t('common.message')} disabled={busy} onPress={() => void message(found.id)} style={{ marginTop: 12, minWidth: 200 }} />
            </>
          ) : offline ? (
            <>
              <WifiOff size={44} color={colors.textSecondary} />
              {note(t('groups.youreOffline'), t('contacts.offlineProfileBody'))}
            </>
          ) : found === 'error' ? (
            <>
              {note(t('contacts.couldntLookUp'), t('contacts.checkConnection'))}
              <Button title={t('common.tryAgain')} variant="secondary" onPress={retry} />
            </>
          ) : <ActivityIndicator color={colors.accentText} size="large" accessibilityLabel={t('common.loading')} />}
      </View>
      <BottomInset />
    </Screen>
  );
}
