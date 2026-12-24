import React, { useState } from 'react';
import { ActivityIndicator, Linking, Pressable, ScrollView, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as ImagePicker from 'expo-image-picker';
import { Image as GalleryIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Header } from '@/components/Header';
import { Logo } from '@/components/Logo';
import { QrCode } from '@/components/QrCode';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson, ME_ID } from '@/data/people';
import { nav } from '@/lib/nav';
import { parseCallLink } from '@/lib/callLinks';
import { parseGroupCode, parseProfileCode, profileCode } from '@/lib/profileLink';
import { getCameraKit } from '@/lib/videoKit';
import { useApp } from '@/store/AppStore';
import { withSystemUi } from '@/lib/appLock';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** Profile sharing: "Share profile" shows your PingUp QR code; "Scan code" reads someone's PingUp QR (camera or a
 *  photo) and opens your chat with them. The code holds only your @username — never your phone number or email. */
export default function ProfileSharing() {
  const { tab } = useLocalSearchParams<{ tab?: string }>();
  const [mode, setMode] = useState<'share' | 'scan'>(tab === 'scan' ? 'scan' : 'share');
  return (
    <Screen>
      <Header title={t('prefs.profileSharing')} />
      <View style={{ paddingHorizontal: 16, paddingTop: 16 }}>
        <View accessibilityRole="tablist" style={{ flexDirection: 'row', borderRadius: 26, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
          {(['share', 'scan'] as const).map((k) => {
            const on = mode === k;
            return (
              <Pressable key={k} onPress={() => setMode(k)} accessibilityRole="tab" accessibilityState={{ selected: on }}
                style={{ flex: 1, height: 48, alignItems: 'center', justifyContent: 'center', backgroundColor: on ? colors.accentTint : 'transparent', borderRightWidth: k === 'share' ? 1 : 0, borderRightColor: colors.border }}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} color={on ? colors.accentText : colors.text}>{k === 'share' ? t('prefs.profileShareTab') : t('prefs.profileScanTab')}</AppText>
              </Pressable>
            );
          })}
        </View>
      </View>
      {mode === 'share' ? <ShareProfile /> : <ScanCode />}
    </Screen>
  );
}

function ShareProfile() {
  const { width } = useWindowDimensions();
  const me = getPerson(ME_ID);
  const qr = Math.min(260, width - 140);
  return (
    <ScrollView contentContainerStyle={{ paddingTop: 72 }}>
      <View style={{ marginHorizontal: 40, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', paddingTop: 52, paddingBottom: 26, paddingHorizontal: 16 }}>
        <View style={{ position: 'absolute', top: -44, borderRadius: 48, borderWidth: 4, borderColor: colors.bg }}>
          <Avatar id={ME_ID} size={88} />
        </View>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 22, textAlign: 'center' }} numberOfLines={1}>{me.name}</AppText>
        <AppText color={colors.textSecondary} style={{ marginTop: 2 }}>@{me.username}</AppText>
        <View style={{ marginTop: 16, padding: 14, borderRadius: 18, backgroundColor: '#FFFFFF' }}>
          <QrCode value={profileCode(me.username)} size={qr} center={<Logo size={Math.round(qr * 0.17)} />} label={t('prefs.profileYourQr')} />
        </View>
      </View>
      <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginHorizontal: 32, marginTop: 22, fontSize: 14, lineHeight: 20 }}>
        {t('prefs.profileQrNote')}
      </AppText>
      <BottomInset />
    </ScrollView>
  );
}

function ScanCode() {
  const kit = getCameraKit();
  if (!kit) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 32 }}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('prefs.profileScanUpdate')}</AppText>
      </View>
    );
  }
  return <Scanner kit={kit} />;
}

function Scanner({ kit }: { kit: NonNullable<ReturnType<typeof getCameraKit>> }) {
  const { CameraView, useCameraPermissions, scanFromURLAsync } = kit;
  const { toast, searchUsers, openChatWith, state } = useApp();
  const { width } = useWindowDimensions();
  const [perm, ask] = useCameraPermissions();
  // one code at a time: the camera reports the same code many times a second
  const [busy, setBusy] = useState(false);
  const [lastBad, setLastBad] = useState('');
  const box = Math.min(260, width - 120);

  /** Find the person behind the code and open (or start) the chat with them. */
  async function openFor(username: string) {
    if (getPerson(ME_ID).username.toLowerCase() === username) return toast(t('prefs.profileOwnQr'));
    setBusy(true);
    try {
      const ids = await searchUsers(`@${username}`);
      const id = ids.find((x) => getPerson(x).username.toLowerCase() === username);
      if (!id) return toast(t('prefs.profileNoAccount'));
      if (state.blocked.includes(id)) return toast(t('prefs.profileBlockedName', { name: getPerson(id).name }));
      const chatId = await openChatWith(id);
      if (chatId) nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
      else toast(t('prefs.profileOpenFailed'));
    } catch {
      toast(t('prefs.profileLookupFailed'));
    } finally {
      setBusy(false);
    }
  }

  const onCode = (data: string) => {
    if (busy) return;
    const username = parseProfileCode(data);
    if (username) return void openFor(username);
    // a group's QR code: show the group, join on tap
    const invite = parseGroupCode(data);
    if (invite) {
      setBusy(true);
      nav.replace({ pathname: '/g/[code]', params: { code: invite } });
      return;
    }
    // a call link's QR: who's calling, join on tap
    const callCode = parseCallLink(data);
    if (callCode) {
      setBusy(true);
      nav.replace({ pathname: '/l/[code]', params: { code: callCode } });
      return;
    }
    if (data !== lastBad) {
      setLastBad(data);
      toast(t('prefs.profileNotPingUpQr'));
    }
  };

  const fromPhoto = async () => {
    if (busy) return;
    const r = await withSystemUi(() => ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 1 })).catch(() => null);
    const uri = r && !r.canceled ? r.assets[0]?.uri : undefined;
    if (!uri) return;
    try {
      const codes = await scanFromURLAsync(uri, ['qr']);
      const hit = codes.map((c) => parseProfileCode(c.data)).find(Boolean);
      const invite = codes.map((c) => parseGroupCode(c.data)).find(Boolean);
      if (hit) void openFor(hit);
      else if (invite) nav.replace({ pathname: '/g/[code]', params: { code: invite } });
      else if (codes.some((c) => parseCallLink(c.data))) nav.replace({ pathname: '/l/[code]', params: { code: codes.map((c) => parseCallLink(c.data)).find(Boolean)! } });
      else toast(codes.length ? t('prefs.profileNotPingUpQr') : t('prefs.profileNoQrInPhoto'));
    } catch {
      toast(t('prefs.profileReadFailed'));
    }
  };

  if (!perm) return <View style={{ flex: 1 }} />;
  if (!perm.granted) {
    return (
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', gap: 14, padding: 32 }}>
        <AppText style={{ textAlign: 'center' }}>{t('prefs.profileAllowCameraScan')}</AppText>
        {/* refused for good ("Don't ask again"): Android shows no prompt any more, only Settings can turn it on */}
        <Pressable onPress={() => (perm.canAskAgain ? void ask() : void Linking.openSettings())} accessibilityRole="button" style={{ backgroundColor: colors.accent, borderRadius: 22, paddingHorizontal: 22, paddingVertical: 10 }}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold }}>{perm.canAskAgain ? t('prefs.profileAllowCamera') : t('prefs.profileOpenSettings')}</AppText>
        </Pressable>
        <Pressable onPress={() => void fromPhoto()} accessibilityRole="button"><AppText color={colors.accentText}>{t('prefs.profileScanPhotoInstead')}</AppText></Pressable>
      </View>
    );
  }
  return (
    <View style={{ flex: 1, marginTop: 16 }}>
      <CameraView
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={busy ? undefined : (r) => onCode(r.data)}
      />
      <View pointerEvents="none" style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}>
        <View style={{ width: box, height: box, borderRadius: 24, borderWidth: 3, borderColor: colors.accentText, alignItems: 'center', justifyContent: 'center' }}>
          {busy ? <ActivityIndicator color={colors.white} size="large" /> : null}
        </View>
        <AppText style={{ marginTop: 20, fontSize: 15, textAlign: 'center', paddingHorizontal: 32 }} color={colors.white}>
          {busy ? t('prefs.profileOpening') : t('prefs.profileScanHint')}
        </AppText>
      </View>
      <View style={{ position: 'absolute', bottom: 28, left: 0, right: 0, alignItems: 'center' }}>
        <Pressable onPress={() => void fromPhoto()} disabled={busy} accessibilityRole="button" accessibilityLabel={t('prefs.profileScanFromPhotoA11y')}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 18, height: 44, borderRadius: 22, backgroundColor: pressed ? 'rgba(60,60,66,0.9)' : 'rgba(22,22,26,0.72)' })}>
          <GalleryIcon size={18} color={colors.white} />
          <AppText color={colors.white}>{t('prefs.profileScanFromPhoto')}</AppText>
        </Pressable>
        <BottomInset />
      </View>
    </View>
  );
}
