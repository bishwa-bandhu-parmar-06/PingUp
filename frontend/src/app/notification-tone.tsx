import React, { useEffect, useState } from 'react';
import { ActivityIndicator, Pressable, ScrollView, View } from 'react-native';
import { useScreenParams } from '@/lib/settingsPane';
import Constants from 'expo-constants';
import * as DocumentPicker from 'expo-document-picker';
import { BellOff, FolderOpen, Music4, Smartphone, Volume2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, SectionLabel } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nativeNotify } from '@/lib/nativeNotify';
import {
  BUNDLED_RINGTONES, BUNDLED_TONES, DEFAULT_RINGTONE, DEFAULT_TONE, notifySettings, rawToneUri, SILENT, toneTitle, useNotifySettings, type Tone,
} from '@/lib/notifySettings';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';
import { t, type TKey } from '@/i18n';

type Cat = 'messages' | 'groups' | 'calls' | 'status';
const TITLES: Record<Cat, TKey> = { messages: 'notify.toneMessages', groups: 'notify.toneGroups', calls: 'notify.ringtone', status: 'notify.toneStatus' };
const PKG = Constants.expoConfig?.android?.package ?? 'app.pingup.mobile';
const MAX_SONG_BYTES = 15 * 1024 * 1024;

/** Settings › Notifications › Notification tone / Ringtone: PingUp's own tones, the phone's sounds (system picker),
 *  or your own music / song. Tapping a tone plays it and selects it. */
export default function NotificationToneScreen() {
  const params = useScreenParams<{ cat?: string }>();
  const cat: Cat = params.cat === 'groups' || params.cat === 'calls' || params.cat === 'status' ? params.cat : 'messages';
  const ringtone = cat === 'calls';
  const s = useNotifySettings();
  const { toast } = useApp();
  const current: Tone = cat === 'calls' ? s.calls.ringtone : s[cat].tone;
  const [busy, setBusy] = useState(false);

  useEffect(() => () => nativeNotify.stopTone(), []);

  const choose = (tone: Tone, preview = true) => {
    if (cat === 'calls') notifySettings.update('calls', { ringtone: tone });
    else notifySettings.update(cat, { tone });
    if (preview && tone.uri !== 'none') nativeNotify.playTone(tone.uri, ringtone, false);
    else nativeNotify.stopTone();
  };

  const phoneSounds = async () => {
    nativeNotify.stopTone();
    if (!nativeNotify.available) return toast(t('notify.phoneSoundsNeedApp'));
    try {
      const picked = await withSystemUi(() => nativeNotify.pickTone(ringtone, current.uri));
      if (picked) choose(picked, false);
    } catch {
      toast(t('notify.phoneSoundsFailed'));
    }
  };

  const mySong = async () => {
    nativeNotify.stopTone();
    if (!nativeNotify.available) return toast(t('notify.musicNeedsApp'));
    const r = await withSystemUi(() => DocumentPicker.getDocumentAsync({ type: 'audio/*', copyToCacheDirectory: true, multiple: false })).catch(() => null);
    const a = r && !r.canceled ? r.assets[0] : null;
    if (!a) return;
    if (a.size && a.size > MAX_SONG_BYTES) return toast(t('notify.songTooBig', { mb: 15 }));
    setBusy(true);
    try {
      const tone = await nativeNotify.importTone(a.uri, a.name || t('notify.myTone'), a.mimeType ?? 'audio/mpeg', ringtone);
      choose(tone, true);
      toast(t(ringtone ? 'notify.isYourRingtone' : 'notify.isYourTone', { title: tone.title }));
    } catch (e) {
      toast((e as { code?: string }).code === 'UNSUPPORTED' ? t('notify.needsAndroid10') : t('notify.songFailed'));
    } finally {
      setBusy(false);
    }
  };

  const bundled = ringtone ? BUNDLED_RINGTONES : BUNDLED_TONES;
  const phoneSound = /^content:\/\/(settings|media\/internal)/.test(current.uri);
  // your own music (imported into the phone's media); the phone's built-in sounds show under "Phone sounds"
  const custom = current.uri.startsWith('content://') && !phoneSound ? current : null;

  return (
    <Screen>
      <Header title={t(TITLES[cat])} />
      <ScrollView contentContainerStyle={{ paddingTop: 8 }}>
        <Card>
          <ToneRow icon={<Volume2 size={18} color={colors.textSecondary} />} title={toneTitle(ringtone ? DEFAULT_RINGTONE : DEFAULT_TONE, ringtone)} sub={t('notify.phoneDefaultSound')}
            selected={current.uri === 'default'} onPress={() => choose(ringtone ? DEFAULT_RINGTONE : DEFAULT_TONE)} />
          <ToneRow icon={<BellOff size={18} color={colors.textSecondary} />} title={toneTitle(SILENT)} sub={ringtone ? t('notify.callsNoRing') : t('notify.silent')}
            selected={current.uri === 'none'} onPress={() => choose(SILENT)} />
          {custom ? (
            <ToneRow icon={<Music4 size={18} color={colors.textSecondary} />} title={custom.title} sub={t('notify.yourMusic')} selected onPress={() => choose(custom)} />
          ) : null}
        </Card>

        <SectionLabel>{ringtone ? t('notify.pingupRingtones') : t('notify.pingupTones')}</SectionLabel>
        <Card>
          {bundled.map((b) => {
            const uri = rawToneUri(PKG, b.id);
            return <ToneRow key={b.id} title={b.title} selected={current.uri === uri} onPress={() => choose({ uri, title: b.title })} />;
          })}
        </Card>

        <SectionLabel>{t('notify.moreSounds')}</SectionLabel>
        <Card>
          <ToneRow icon={<Smartphone size={18} color={colors.textSecondary} />} title={t('notify.phoneSounds')} sub={phoneSound ? current.title : ringtone ? t('notify.pickRingtones') : t('notify.pickNotifSounds')}
            selected={phoneSound} onPress={() => void phoneSounds()} action />
          <ToneRow icon={busy ? <ActivityIndicator size="small" color={colors.accentText} /> : <FolderOpen size={18} color={colors.textSecondary} />}
            title={t('notify.yourMusic')} sub={t('notify.yourMusicSub')} selected={false} onPress={() => { if (!busy) void mySong(); }} action />
        </Card>
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 24, paddingTop: 14, lineHeight: 18 }}>
          {ringtone
            ? t('notify.ringNote')
            : t('notify.toneNote')}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}

function ToneRow({ icon, title, sub, selected, onPress, action }: { icon?: React.ReactNode; title: string; sub?: string; selected: boolean; onPress: () => void; action?: boolean }) {
  return (
    <Pressable onPress={onPress} accessibilityRole={action ? 'button' : 'radio'} accessibilityState={action ? undefined : { checked: selected }} accessibilityLabel={title}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 13, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
      {action ? null : (
        <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: selected ? colors.accentText : colors.textSecondary, alignItems: 'center', justifyContent: 'center' }}>
          {selected ? <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: colors.accentText }} /> : null}
        </View>
      )}
      {icon ? <View style={{ width: 22, alignItems: 'center' }}>{icon}</View> : null}
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontSize: 15, fontFamily: selected ? fonts.semibold : fonts.medium }} numberOfLines={1}>{title}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 1 }}>{sub}</AppText> : null}
      </View>
    </Pressable>
  );
}
