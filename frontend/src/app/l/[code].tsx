import React, { useEffect, useState } from 'react';
import { ActivityIndicator, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Link as LinkIcon, Phone, ShieldCheck, Video, WifiOff } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Button } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { isCallCode } from '@/lib/callLinks';
import { groupCall, useGroupCall, type LinkPreview } from '@/lib/groupCall';
import { useApp } from '@/store/AppStore';
import { t } from '@/i18n';
import { colors, fonts } from '@/theme';

/** A call link (pingup://l/<code>, shared or scanned): who's calling and who's in it, then Join. */
export default function JoinCallLink() {
  const { code } = useLocalSearchParams<{ code?: string }>();
  const { state } = useApp();
  const { ready } = useGroupCall();
  const valid = isCallCode(code);
  const [found, setInfo] = useState<LinkPreview | null | 'none'>(null);
  const info = valid ? found : 'none';
  const [joining, setJoining] = useState(false);
  // offline the preview can't be fetched: say so instead of calling the link unavailable
  const offline = state.live && !state.online;
  // back online: fetch the preview again (state adjusted during render, like g/[code])
  const [wasOffline, setWasOffline] = useState(offline);
  if (wasOffline !== offline) {
    setWasOffline(offline);
    if (!offline) setInfo(null);
  }

  useEffect(() => {
    if (!state.live || offline || !ready || found !== null || !isCallCode(code)) return;
    let off = false;
    void groupCall.preview(code).then((p) => { if (!off) setInfo(p ?? 'none'); });
    return () => { off = true; };
  }, [state.live, offline, ready, found, code]);

  const join = async () => {
    if (!isCallCode(code) || joining) return;
    setJoining(true);
    const ok = await groupCall.joinLink(code);
    if (ok) router.replace('/call/group');
    else setJoining(false);
  };

  return (
    <Screen>
      <Header title={t('calls.callLink')} />
      {valid && offline && (info === null || info === 'none') ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <WifiOff size={40} color={colors.textSecondary} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>{t('calls.offlineTitle')}</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('calls.offlineLinkSub')}</AppText>
        </View>
      ) : valid && !state.live ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>{t('calls.signInTitle')}</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('calls.signInSub')}</AppText>
        </View>
      ) : info === null ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <ActivityIndicator color={colors.accentText} />
          {!ready ? <AppText color={colors.textSecondary}>{t('calls.connecting')}</AppText> : null}
        </View>
      ) : info === 'none' ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <LinkIcon size={40} color={colors.textTertiary} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17, textAlign: 'center' }}>{t('calls.unavailable')}</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('calls.unavailableSub')}</AppText>
        </View>
      ) : (
        <>
          <View style={{ alignItems: 'center', paddingTop: 40, paddingHorizontal: 24, gap: 10 }}>
            {info.creator ? <Avatar id={info.creator.id} size={96} /> : null}
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, textAlign: 'center' }}>{info.mine ? t('calls.yourLink') : t('calls.someonesCall', { name: info.creator?.name ?? t('calls.someone') })}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {info.media === 'video' ? <Video size={16} color={colors.textSecondary} /> : <Phone size={16} color={colors.textSecondary} />}
              <AppText color={colors.textSecondary}>{t(info.media === 'video' ? 'calls.pingupVideo' : 'calls.pingupVoice')}</AppText>
            </View>
            {info.requireApproval && !info.mine ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={15} color={colors.textSecondary} />
                <AppText variant="caption" color={colors.textSecondary}>{t('calls.hostLetsIn')}</AppText>
              </View>
            ) : null}
            <AppText style={{ marginTop: 16 }} color={colors.textSecondary}>
              {info.active ? (info.inCall.length ? t('calls.inCallList', { names: info.inCall.map((p) => p.name).join(', ') }) : t('calls.callStarted')) : t('calls.nobodyYet')}
            </AppText>
            {info.inCall.length ? (
              <View style={{ flexDirection: 'row' }}>
                {info.inCall.slice(0, 4).map((p, i) => <View key={p.id} style={{ marginLeft: i ? -12 : 0 }}><Avatar id={p.id} size={40} /></View>)}
              </View>
            ) : null}
          </View>
          <View style={{ flex: 1 }} />
          <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
            <Button title={joining ? t('calls.joining') : info.requireApproval && !info.mine ? t('calls.askToJoin') : t('calls.joinCall')} onPress={() => void join()} disabled={joining} />
          </View>
          <BottomInset />
        </>
      )}
    </Screen>
  );
}
