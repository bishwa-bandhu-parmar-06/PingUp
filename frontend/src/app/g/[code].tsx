import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Image, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { Users, WifiOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import type { GroupInvitePreview } from '@/store/live';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** A scanned group QR / opened invite: shows the group (name, icon, size — never its members) and joins only when
 *  you tap Join. With "Require admin approval" it sends a request instead. */
export default function JoinGroup() {
  const raw = useLocalSearchParams<{ code?: string }>().code ?? '';
  const code = /^[A-Za-z0-9]{6,24}$/.test(raw) ? raw : '';
  const { groupAction, toast, state } = useApp();
  const [info, setInfo] = useState<GroupInvitePreview | null | 'error' | 'loading'>(code ? 'loading' : 'error');
  const [busy, setBusy] = useState(false);
  // offline the preview can't be fetched: say so (with Try again) instead of calling the invite invalid
  const offline = state.live && !state.online;
  const [attempt, setAttempt] = useState(0);
  // back online: show the spinner again while the preview is fetched (state adjusted during render)
  const [wasOffline, setWasOffline] = useState(offline);
  if (wasOffline !== offline) {
    setWasOffline(offline);
    if (!offline && code) setInfo('loading');
  }

  // the store's actions change identity with every update: read the latest without refetching
  const act = useRef(groupAction);
  useEffect(() => { act.current = groupAction; }, [groupAction]);
  useEffect(() => {
    if (!code || offline) return;
    let off = false;
    void act.current((l) => l.invitePreview(code), 'This invite isn’t valid anymore').then((r) => { if (!off) setInfo(r ?? 'error'); });
    return () => { off = true; };
    // back online (or Try again): fetch it again
  }, [code, offline, attempt]);

  const join = async () => {
    if (busy || typeof info !== 'object' || !info) return;
    if (info.alreadyMember && info.chatId) return nav.replace({ pathname: '/chat/[id]', params: { id: info.chatId } });
    setBusy(true);
    const r = await groupAction((l) => l.joinGroup(code), 'Couldn’t join the group');
    setBusy(false);
    if (!r) return;
    if (r.pending) {
      toast('Request sent — an admin needs to approve it');
      setInfo({ ...info, requested: true });
      return;
    }
    nav.replace({ pathname: '/chat/[id]', params: { id: r.chatId } });
  };

  return (
    <Screen>
      <Header title="Group invite" />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 }}>
        {code && offline && (info === 'loading' || info === 'error') ? (
          <>
            <WifiOff size={44} color={colors.textSecondary} />
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>You’re offline</AppText>
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Connect to the internet to see this group invite. It opens by itself once you’re back online.</AppText>
          </>
        ) : !state.live && code ? (
          <>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>Sign in to join groups</AppText>
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Group invites work once you’re signed in to PingUp.</AppText>
          </>
        ) : info === 'loading' ? (
          <ActivityIndicator color={colors.accentText} size="large" />
        ) : info === 'error' || !info ? (
          <>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>This invite isn’t valid</AppText>
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>The QR code may have been reset by a group admin. Ask them for a new one.</AppText>
            {code ? (
              <Pressable onPress={() => { setInfo('loading'); setAttempt((n) => n + 1); }} accessibilityRole="button" hitSlop={8} style={{ padding: 8 }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>Try again</AppText>
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            {info.avatarUrl ? (
              <Image source={{ uri: info.avatarUrl }} style={{ width: 112, height: 112, borderRadius: 56 }} />
            ) : (
              <View style={{ width: 112, height: 112, borderRadius: 56, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
                <Users size={48} color={colors.textSecondary} />
              </View>
            )}
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }} numberOfLines={2}>{info.title}</AppText>
            <AppText color={colors.textSecondary}>Group · {info.memberCount} member{info.memberCount === 1 ? '' : 's'}</AppText>
            {info.description ? <AppText style={{ textAlign: 'center' }} numberOfLines={4}>{info.description}</AppText> : null}
            {info.approvalRequired && !info.alreadyMember ? (
              <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>An admin must approve your request to join.</AppText>
            ) : null}
            {!state.live ? null : (
              <Pressable
                onPress={() => void join()}
                disabled={busy || (info.requested && !info.alreadyMember)}
                accessibilityRole="button"
                style={{ marginTop: 12, minWidth: 200, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 24, borderRadius: 24, backgroundColor: info.requested && !info.alreadyMember ? colors.raised : colors.accent }}
              >
                <AppText color={colors.white} style={{ fontFamily: fonts.semibold, fontSize: 16 }}>
                  {busy ? 'Joining…' : info.alreadyMember ? 'Open group' : info.requested ? 'Request sent' : info.approvalRequired ? 'Request to join' : 'Join group'}
                </AppText>
              </Pressable>
            )}
          </>
        )}
      </View>
      <BottomInset />
    </Screen>
  );
}
