import React, { useEffect, useRef, useState } from 'react';
import { Linking, Pressable, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { ScanLine, ShieldCheck, ShieldAlert, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { Header } from '@/components/Header';
import { QrCode } from '@/components/QrCode';
import { BottomInset, Screen } from '@/components/Screen';
import { getPerson } from '@/data/people';
import { formatSafetyNumber, safetyQrCheck, safetyQrPayload } from '@/lib/e2ee/safetyNumber';
import { log } from '@/lib/storage/expo';
import { getCameraKit } from '@/lib/videoKit';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Scan the other phone's security-code QR: a match verifies the chat (like WhatsApp's "Scan code"). */
function CodeScanner({ onCode, onClose }: { onCode: (data: string) => void; onClose: () => void }) {
  const kit = getCameraKit();
  if (!kit) {
    return (
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Scanning needs the latest version of PingUp. Compare the numbers instead.</AppText>
    );
  }
  return <CameraScanner kit={kit} onCode={onCode} onClose={onClose} />;
}
function CameraScanner({ kit, onCode, onClose }: { kit: NonNullable<ReturnType<typeof getCameraKit>>; onCode: (data: string) => void; onClose: () => void }) {
  const { CameraView, useCameraPermissions } = kit;
  const [perm, ask] = useCameraPermissions();
  // one answer per code shown: the camera reports the same code many times a second
  const handled = useRef(false);
  if (!perm) return <View style={{ height: 280 }} />;
  if (!perm.granted) {
    return (
      <View style={{ alignItems: 'center', gap: 12 }}>
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>Allow camera access to scan the code on their phone.</AppText>
        <Button title={perm.canAskAgain ? 'Allow camera' : 'Open settings'} onPress={() => (perm.canAskAgain ? void ask() : void Linking.openSettings())} />
        <Button title="Cancel" variant="text" onPress={onClose} />
      </View>
    );
  }
  return (
    <View style={{ width: 280, height: 280, borderRadius: 20, overflow: 'hidden', backgroundColor: colors.black }}>
      <CameraView
        style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }}
        facing="back"
        barcodeScannerSettings={{ barcodeTypes: ['qr'] }}
        onBarcodeScanned={(r) => {
          if (handled.current) return;
          handled.current = true;
          onCode(r.data);
          setTimeout(() => { handled.current = false; }, 2000);
        }}
      />
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel="Stop scanning" hitSlop={8}
        style={{ position: 'absolute', top: 10, right: 10, width: 36, height: 36, borderRadius: 18, backgroundColor: colors.scrim, alignItems: 'center', justifyContent: 'center' }}>
        <X size={20} color={colors.white} />
      </Pressable>
    </View>
  );
}

/** Verify security code — the 60-digit safety number (and QR) for this chat. Both phones compute the same number
 *  from the two identity keys; compare it in person or over a call. If it matches, nobody is in the middle. */
export default function VerifySecurityCode() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { security, toast } = useApp();
  const person = getPerson(id ?? '');
  const [number, setNumber] = useState<string | null | undefined>(undefined);
  const [verified, setVerified] = useState(false);
  const [scanning, setScanning] = useState(false);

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

  const onScanned = async (data: string) => {
    if (!number || !security || !id) return;
    const r = safetyQrCheck(data, number);
    if (r === 'not-a-code') return toast('That isn’t a PingUp security code');
    setScanning(false);
    if (r === 'mismatch') return toast(`This code doesn’t match. Make sure you’re scanning ${person.name}’s code for this chat.`);
    if (!verified) { await security.setVerified(id, true); setVerified(true); }
    toast(`Security code matches — ${person.name} is verified`);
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
            {scanning ? (
              <CodeScanner onCode={(d) => void onScanned(d)} onClose={() => setScanning(false)} />
            ) : (
              <View style={{ padding: 14, borderRadius: 18, backgroundColor: colors.white }}>
                <QrCode value={safetyQrPayload(number).toUpperCase()} size={220} mode="Alphanumeric" quiet={2} label="Security code QR" />
              </View>
            )}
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
              To verify that messages with {person.name} are end-to-end encrypted, compare this code with the one on their phone — in person, or read it out on a call. If they match, nobody else can read your chat.
            </AppText>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 18 }}>
              The code changes when either of you reinstalls PingUp or moves to a new phone. You’ll see a notice in the chat when it does.
            </AppText>
            {!scanning ? <Button title="Scan code" variant="secondary" icon={ScanLine} onPress={() => setScanning(true)} style={{ alignSelf: 'stretch' }} /> : null}
            <Button title={verified ? 'Mark as not verified' : 'Mark as verified'} variant={verified ? 'secondary' : 'primary'} onPress={() => void toggle()} style={{ alignSelf: 'stretch' }} />
          </>
        )}
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
