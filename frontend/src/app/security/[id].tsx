import React, { useEffect, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ShieldCheck, ShieldAlert } from 'lucide-react-native';
import makeQr from 'qrcode-generator';
import Svg, { Path, Rect } from 'react-native-svg';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { formatSafetyNumber, safetyQrPayload } from '@/lib/e2ee/safetyNumber';
import { log } from '@/lib/storage/expo';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** One QR path (all dark modules) — cheap to render, crisp at any size. */
function QrCode({ value, size }: { value: string; size: number }) {
  const { d, n } = qrPath(value);
  const quiet = 2;
  return (
    <Svg width={size} height={size} viewBox={`${-quiet} ${-quiet} ${n + quiet * 2} ${n + quiet * 2}`} accessibilityLabel="Security code QR">
      <Rect x={-quiet} y={-quiet} width={n + quiet * 2} height={n + quiet * 2} fill="#FFFFFF" />
      <Path d={d} fill="#000000" />
    </Svg>
  );
}
function qrPath(value: string) {
  const qr = makeQr(0, 'M');
  qr.addData(value, 'Alphanumeric');
  qr.make();
  return pathOf(qr);
}
function pathOf(qr: ReturnType<typeof makeQr>) {
  const n = qr.getModuleCount();
  let d = '';
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c} ${r}h1v1h-1z`;
  return { d, n };
}

/**
 * Verify security code — the 60-digit safety number (and QR) for this chat. Both phones compute the
 * same number from the two identity keys; compare it in person or over a call. If it matches, nobody
 * is in the middle. It changes when either of you reinstalls PingUp.
 */
export default function VerifySecurityCode() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { security, toast } = useApp();
  const person = getPerson(id ?? '');
  const [number, setNumber] = useState<string | null | undefined>(undefined);
  const [verified, setVerified] = useState(false);

  useEffect(() => {
    if (!security || !id) return;
    let alive = true;
    void (async () => {
      try {
        const n = await security.safetyNumber(id);
        const v = await security.isVerified(id);
        if (alive) { setNumber(n); setVerified(v); }
      } catch (e) {
        log.warn('safety_number_failed', { err: e });
        if (alive) setNumber(null);
      }
    })();
    return () => { alive = false; };
  }, [security, id]);

  const toggle = async () => {
    if (!security || !id) return;
    await security.setVerified(id, !verified);
    setVerified(!verified);
    toast(verified ? 'Marked as not verified' : `${person.name} is verified`);
  };

  const groups = number ? formatSafetyNumber(number).split(' ') : [];
  return (
    <Screen>
      <Header title="Verify security code" />
      <ScrollView contentContainerStyle={{ padding: 20, alignItems: 'center', gap: 18 }}>
        {!security ? (
          <AppText color={colors.textSecondary}>Security codes are available in the Android app.</AppText>
        ) : number === undefined ? (
          <AppText color={colors.textSecondary}>Loading…</AppText>
        ) : number === null ? (
          <View style={{ alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={36} color={colors.textSecondary} />
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>
              No security code yet. Send {person.name} a message first — or they haven’t opened the latest PingUp yet.
            </AppText>
          </View>
        ) : (
          <>
            <View style={{ padding: 14, borderRadius: 18, backgroundColor: '#FFFFFF' }}>
              <QrCode value={safetyQrPayload(number).toUpperCase()} size={220} />
            </View>
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', width: 300, rowGap: 10 }} accessibilityLabel={`Security code ${groups.join(' ')}`}>
              {groups.map((g, i) => (
                <AppText key={i} style={{ width: 75, textAlign: 'center', fontFamily: fonts.medium, fontSize: 19, letterSpacing: 1.5 }}>{g}</AppText>
              ))}
            </View>
            {verified ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color={colors.accentText} />
                <AppText color={colors.accentText} style={{ fontFamily: fonts.medium }}>Verified</AppText>
              </View>
            ) : null}
            <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 20 }}>
              To verify that messages and calls with {person.name} are end-to-end encrypted, compare this code with the one on their phone — in person, or read it out on a call. If they match, nobody else can read your chat.
            </AppText>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 18 }}>
              The code changes when either of you reinstalls PingUp or moves to a new phone. You’ll see a notice in the chat when it does.
            </AppText>
            <Button title={verified ? 'Mark as not verified' : 'Mark as verified'} variant={verified ? 'secondary' : 'primary'} onPress={() => void toggle()} style={{ alignSelf: 'stretch' }} />
          </>
        )}
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
