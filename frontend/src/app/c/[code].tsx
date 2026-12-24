import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { WifiOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { CommunityAvatar, useCommunityRun } from '@/components/CommunityBits';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { isInviteCode, type CommunityPreview } from '@/lib/communityCore';
import { communities } from '@/lib/communityStore';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** A community invite: shows the community (name, photo, size — never its members or groups) and joins only
 *  on a tap. Joining adds you to its announcements. */
export default function JoinCommunity() {
  const raw = useLocalSearchParams<{ code?: string }>().code ?? '';
  const code = isInviteCode(raw) ? raw : '';
  const { state } = useApp();
  const run = useCommunityRun();
  const offline = state.live && !state.online;
  const [info, setInfo] = useState<CommunityPreview | 'loading' | 'error'>(code ? 'loading' : 'error');
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!code || offline || !state.live) return;
    let off = false;
    void communities.preview(code).then((r) => { if (!off) setInfo(r); }, () => { if (!off) setInfo('error'); });
    return () => { off = true; };
  }, [code, offline, attempt, state.live]);

  const join = async () => {
    if (busy || typeof info !== 'object') return;
    if (info.alreadyMember && info.communityId) return nav.replace({ pathname: '/community/[id]', params: { id: info.communityId } });
    setBusy(true);
    const r = await run(() => communities.join(code));
    setBusy(false);
    if (r) nav.replace({ pathname: '/community/[id]', params: { id: r.communityId } });
  };

  return (
    <Screen>
      <Header title={t('communities.invite')} />
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 12 }}>
        {code && offline && typeof info !== 'object' ? (
          <>
            <WifiOff size={44} color={colors.textSecondary} />
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>{t('groups.youreOffline')}</AppText>
          </>
        ) : !state.live && code ? (
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>{t('communities.signInToJoin')}</AppText>
        ) : info === 'loading' ? (
          <ActivityIndicator color={colors.accentText} size="large" />
        ) : info === 'error' ? (
          <>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>{t('communities.inviteNotValid')}</AppText>
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('communities.inviteNotValidBody')}</AppText>
            {code ? (
              <Pressable onPress={() => { setInfo('loading'); setAttempt((n) => n + 1); }} accessibilityRole="button" hitSlop={8} style={{ padding: 8 }}>
                <AppText style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('common.tryAgain')}</AppText>
              </Pressable>
            ) : null}
          </>
        ) : (
          <>
            <CommunityAvatar id={`invite-${code}`} name={info.name} avatarUrl={info.avatarUrl} size={112} />
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }} numberOfLines={2}>{info.name}</AppText>
            <AppText color={colors.textSecondary}>{t('communities.summary', { count: info.memberCount, groups: info.groupCount })}</AppText>
            {info.description ? <AppText style={{ textAlign: 'center' }} numberOfLines={4}>{info.description}</AppText> : null}
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('communities.joinNote')}</AppText>
            <Pressable
              onPress={() => void join()}
              disabled={busy}
              accessibilityRole="button"
              style={{ marginTop: 12, minWidth: 200, alignItems: 'center', paddingVertical: 12, paddingHorizontal: 24, borderRadius: 24, backgroundColor: colors.accent }}
            >
              <AppText color={colors.white} style={{ fontFamily: fonts.semibold, fontSize: 16 }}>
                {busy ? t('communities.joining') : info.alreadyMember ? t('communities.openCommunity') : t('communities.joinCommunity')}
              </AppText>
            </Pressable>
          </>
        )}
      </View>
      <BottomInset />
    </Screen>
  );
}
