import React, { useEffect, useState } from 'react';
import { BackHandler, ScrollView, StyleSheet, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ChevronRight, KeyRound, LockKeyhole } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Card, RadioRow, Row, SectionLabel, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { PinPad } from '@/components/PinPad';
import { BottomInset, Screen } from '@/components/Screen';
import { appLock, useAppLock } from '@/lib/appLock';
import { AUTO_LOCK_OPTIONS, DEFAULT_AUTO_LOCK, autoLockLabel, type AutoLockDelay } from '@/lib/appLockCore';
import { usePinCheck } from '@/lib/usePinCheck';
import type { VerifyResult } from '@/services/pinVault';
import { useApp } from '@/store/AppStore';
import { t, type TKey } from '@/i18n';
import { colors } from '@/theme';

const AUTO_LOCK_SUB: Record<AutoLockDelay, TKey> = {
  immediate: 'auth.autoLockSubImmediate',
  '1m': 'auth.autoLockSubRecommended',
  '30m': 'auth.autoLockSubLeast',
};

type Flow = 'enable' | 'disable' | 'change';

/** Settings › Privacy › App lock — a 4-digit PIN (on-screen keypad, no fingerprint / face unlock) asked for when
 *  PingUp opens or comes back after the auto-lock time. */
export default function AppLockSettings() {
  const { toast } = useApp();
  const { enabled, delay } = useAppLock();
  const [flow, setFlow] = useState<Flow | null>(null);

  const pickDelay = (d: AutoLockDelay) => {
    if (d === delay) return;
    appLock.setDelay(d).then(() => toast(t('auth.autoLockToast', { delay: autoLockLabel(d).toLowerCase() }))).catch(() => toast(t('auth.couldntSave')));
  };
  const done = (msg: string) => { setFlow(null); toast(msg); };

  return (
    <Screen>
      <Header title={t('auth.appLock')} />
      <ScrollView>
        <View style={{ alignItems: 'center', paddingHorizontal: 32, paddingTop: 24, paddingBottom: 8 }}>
          <View style={{ width: 64, height: 64, borderRadius: 20, backgroundColor: colors.accentTint, alignItems: 'center', justifyContent: 'center' }}>
            <LockKeyhole size={30} color={colors.accentText} />
          </View>
          <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginTop: 14 }}>
            {t('auth.appLockIntro')}
          </AppText>
        </View>
        <Card style={{ marginTop: 12 }}>
          <Row
            icon={LockKeyhole}
            title={t('auth.enableAppLock')}
            subtitle={enabled ? t('common.on') : t('common.off')}
            onPress={() => setFlow(enabled ? 'disable' : 'enable')}
            right={<Toggle value={enabled} onChange={(v) => setFlow(v ? 'enable' : 'disable')} label={t('auth.enableAppLock')} />}
          />
          {enabled ? (
            <Row icon={KeyRound} title={t('auth.changePin')} onPress={() => setFlow('change')} right={<ChevronRight size={17} color={colors.textSecondary} />} />
          ) : null}
        </Card>
        {enabled ? (
          <>
            <SectionLabel>{t('auth.autoLock')}</SectionLabel>
            <Card>
              {AUTO_LOCK_OPTIONS.map((d) => (
                <RadioRow key={d} label={autoLockLabel(d)} sub={t(AUTO_LOCK_SUB[d])} selected={delay === d} onPress={() => pickDelay(d)} />
              ))}
            </Card>
          </>
        ) : null}
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 24, marginTop: 16 }}>
          {t('auth.appLockFooter')}
        </AppText>
        <BottomInset extra={24} />
      </ScrollView>
      {flow ? (
        <PinFlow
          key={flow}
          flow={flow}
          onCancel={() => setFlow(null)}
          onDone={done}
        />
      ) : null}
    </Screen>
  );
}

type Step = 'current' | 'new' | 'confirm';
const TITLES: Record<Step, TKey> = { current: 'auth.pinTitleCurrent', new: 'auth.pinTitleNew', confirm: 'auth.pinTitleConfirm' };

/** Full-screen PIN steps (not a Modal, so the app lock overlay can always cover it). */
function PinFlow({ flow, onCancel, onDone }: { flow: Flow; onCancel: () => void; onDone: (msg: string) => void }) {
  const insets = useSafeAreaInsets();
  const [step, setStep] = useState<Step>(flow === 'enable' ? 'new' : 'current');
  const [first, setFirst] = useState('');
  const [mismatch, setMismatch] = useState<string>();
  // turning off checks (and clears) in one go; Change PIN only checks
  const check = usePinCheck((pin): Promise<VerifyResult> => (flow === 'disable' ? appLock.disable(pin) : appLock.verify(pin)));

  useEffect(() => {
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { onCancel(); return true; });
    return () => sub.remove();
  }, [onCancel]);

  const onComplete = async (pin: string): Promise<boolean> => {
    if (step === 'current') {
      const ok = await check.attempt(pin);
      if (!ok) return false;
      if (flow === 'disable') { onDone(t('auth.appLockOff')); return true; }
      setStep('new');
      return true;
    }
    if (step === 'new') {
      setFirst(pin);
      setMismatch(undefined);
      setStep('confirm');
      return true;
    }
    if (pin !== first) {
      setFirst('');
      setMismatch(t('auth.pinMismatch'));
      setStep('new');
      return false;
    }
    try {
      if (flow === 'enable') {
        await appLock.enable(pin, DEFAULT_AUTO_LOCK);
        onDone(t('auth.appLockOn'));
      } else {
        await appLock.changePin(pin);
        onDone(t('auth.pinChanged'));
      }
      return true;
    } catch {
      setMismatch(t('auth.pinSaveFailed'));
      setStep('new');
      return false;
    }
  };

  const title = flow === 'disable' ? t('auth.turnOffAppLock') : flow === 'change' ? t('auth.changePin') : t('auth.setUpAppLock');
  const hint = step === 'current'
    ? t('auth.pinHintCurrent')
    : step === 'new' ? t('auth.pinHintNew') : t('auth.pinHintConfirm');
  return (
    <View style={[StyleSheet.absoluteFill, { backgroundColor: colors.bg, paddingTop: insets.top }]}>
      <Header title={title} back={onCancel} />
      <View style={{ flex: 1, alignItems: 'center', paddingTop: 48, paddingHorizontal: 28 }}>
        <PinPad
          title={t(TITLES[step])}
          message={hint}
          error={step === 'current' ? check.error : mismatch}
          disabled={step === 'current' && check.locked}
          onComplete={onComplete}
          resetKey={step}
        />
      </View>
    </View>
  );
}
