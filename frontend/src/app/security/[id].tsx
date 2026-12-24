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
import { t } from '@/i18n';

/** Scan the other phone's security-code QR: a match verifies the chat (like WhatsApp's "Scan code"). */
function CodeScanner({ onCode, onClose }: { onCode: (data: string) => void; onClose: () => void }) {
  const kit = getCameraKit();
  if (!kit) {
    return (
      <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('contacts.scanNeedsUpdate')}</AppText>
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
        <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>{t('contacts.allowCameraScan')}</AppText>
        <Button title={perm.canAskAgain ? t('contacts.allowCamera') : t('contacts.openSettings')} onPress={() => (perm.canAskAgain ? void ask() : void Linking.openSettings())} />
        <Button title={t('common.cancel')} variant="text" onPress={onClose} />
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
      <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={t('contacts.stopScanning')} hitSlop={8}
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
    toast(verified ? t('contacts.markedNotVerified') : t('contacts.isVerified', { name: person.name }));
  };

  const onScanned = async (data: string) => {
    if (!number || !security || !id) return;
    const r = safetyQrCheck(data, number);
    if (r === 'not-a-code') return toast(t('contacts.notACode'));
    setScanning(false);
    if (r === 'mismatch') return toast(t('contacts.codeMismatch', { name: person.name }));
    if (!verified) { await security.setVerified(id, true); setVerified(true); }
    toast(t('contacts.codeMatches', { name: person.name }));
  };

  const groups = number ? formatSafetyNumber(number).split(' ') : [];
  return (
    <Screen>
      <Header title={t('contacts.verifyCode')} />
      <ScrollView contentContainerStyle={{ padding: 20, alignItems: 'center', gap: 18 }}>
        {!security ? (
          <AppText color={colors.textSecondary}>{t('contacts.codesAndroid')}</AppText>
        ) : number === undefined ? (
          <AppText color={colors.textSecondary}>{t('common.loading')}</AppText>
        ) : number === null ? (
          <View style={{ alignItems: 'center', gap: 10 }}>
            <ShieldAlert size={36} color={colors.textSecondary} />
            <AppText color={colors.textSecondary} style={{ textAlign: 'center' }}>
              {t('contacts.noCodeYet', { name: person.name })}
            </AppText>
          </View>
        ) : (
          <>
            {scanning ? (
              <CodeScanner onCode={(d) => void onScanned(d)} onClose={() => setScanning(false)} />
            ) : (
              <View style={{ padding: 14, borderRadius: 18, backgroundColor: colors.white }}>
                <QrCode value={safetyQrPayload(number).toUpperCase()} size={220} mode="Alphanumeric" quiet={2} label={t('contacts.securityQr')} />
              </View>
            )}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', width: 300, rowGap: 10 }} accessibilityLabel={t('contacts.securityCodeA11y', { code: groups.join(' ') })}>
              {groups.map((g, i) => (
                <AppText key={i} style={{ width: 75, textAlign: 'center', fontFamily: fonts.medium, fontSize: 19, letterSpacing: 1.5 }}>{g}</AppText>
              ))}
            </View>
            {verified ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                <ShieldCheck size={18} color={colors.accentText} />
                <AppText color={colors.accentText} style={{ fontFamily: fonts.medium }}>{t('contacts.verified')}</AppText>
              </View>
            ) : null}
            <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 20 }}>
              {t('contacts.verifyBody', { name: person.name })}
            </AppText>
            <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 18 }}>
              {t('contacts.codeChanges')}
            </AppText>
            {!scanning ? <Button title={t('contacts.scanCode')} variant="secondary" icon={ScanLine} onPress={() => setScanning(true)} style={{ alignSelf: 'stretch' }} /> : null}
            <Button title={verified ? t('contacts.markNotVerified') : t('contacts.markVerified')} variant={verified ? 'secondary' : 'primary'} onPress={() => void toggle()} style={{ alignSelf: 'stretch' }} />
          </>
        )}
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
