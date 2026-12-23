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
      <Header title="Call link" />
      {valid && offline && (info === null || info === 'none') ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <WifiOff size={40} color={colors.textSecondary} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>You’re offline</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Connect to the internet to see this call link. It opens by itself once you’re back online.</AppText>
        </View>
      ) : valid && !state.live ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>Sign in to join calls</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Call links work once you’re signed in to PingUp.</AppText>
        </View>
      ) : info === null ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 12 }}>
          <ActivityIndicator color={colors.accentText} />
          {!ready ? <AppText color={colors.textSecondary}>Connecting…</AppText> : null}
        </View>
      ) : info === 'none' ? (
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32, gap: 10 }}>
          <LinkIcon size={40} color={colors.textTertiary} />
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 17 }}>This call link isn’t available</AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>It may have been deleted. Ask the person who shared it for a new one.</AppText>
        </View>
      ) : (
        <>
          <View style={{ alignItems: 'center', paddingTop: 40, paddingHorizontal: 24, gap: 10 }}>
            {info.creator ? <Avatar id={info.creator.id} size={96} /> : null}
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 20, textAlign: 'center' }}>{info.mine ? 'Your call link' : `${info.creator?.name ?? 'Someone'}’s call`}</AppText>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              {info.media === 'video' ? <Video size={16} color={colors.textSecondary} /> : <Phone size={16} color={colors.textSecondary} />}
              <AppText color={colors.textSecondary}>PingUp {info.media} call</AppText>
            </View>
            {info.requireApproval && !info.mine ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
                <ShieldCheck size={15} color={colors.textSecondary} />
                <AppText variant="caption" color={colors.textSecondary}>The host lets people in</AppText>
              </View>
            ) : null}
            <AppText style={{ marginTop: 16 }} color={colors.textSecondary}>
              {info.active ? (info.inCall.length ? `In call: ${info.inCall.map((p) => p.name).join(', ')}` : 'The call has started') : 'Nobody’s in the call yet'}
            </AppText>
            {info.inCall.length ? (
              <View style={{ flexDirection: 'row' }}>
                {info.inCall.slice(0, 4).map((p, i) => <View key={p.id} style={{ marginLeft: i ? -12 : 0 }}><Avatar id={p.id} size={40} /></View>)}
              </View>
            ) : null}
          </View>
          <View style={{ flex: 1 }} />
          <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
            <Button title={joining ? 'Joining…' : info.requireApproval && !info.mine ? 'Ask to join' : 'Join call'} onPress={() => void join()} disabled={joining} />
          </View>
          <BottomInset />
        </>
      )}
    </Screen>
  );
}
