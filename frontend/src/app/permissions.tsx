import React, { useEffect, useState } from 'react';
import { AppState, Pressable, ScrollView, View } from 'react-native';
import { router } from 'expo-router';
import { Bell, Camera, Check, Contact, Mic, PhoneIncoming, Settings as SettingsIcon, ShieldCheck, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button } from '@/components/Controls';
import { BottomInset, Screen } from '@/components/Screen';
import {
  checkPermission, markPermissionsOnboardingDone, needsFullScreenPermission, openAppSettings, requestPermission, type PermKey, type PermState,
} from '@/lib/appPermissions';
import { appLockSession } from '@/lib/appLock';
import { useContacts } from '@/lib/useContacts';
import { useApp } from '@/store/AppStore';
import { t, type TKey } from '@/i18n';
import { colors, fonts } from '@/theme';

/** Android's permission prompt pauses PingUp: App lock doesn't count that as leaving */
async function ask(key: PermKey, askContacts: () => Promise<string>): Promise<PermState> {
  const done = appLockSession.expectSystemUi();
  try {
    return await requestPermission(key, askContacts);
  } finally {
    setTimeout(done, 800); // the prompt's own resume is delivered just after it answers
  }
}

const ITEMS: { key: PermKey; icon: LucideIcon; title: TKey; why: TKey }[] = [
  { key: 'contacts', icon: Contact, title: 'onboarding.permContacts', why: 'onboarding.permContactsWhy' },
  { key: 'notifications', icon: Bell, title: 'onboarding.permNotifications', why: 'onboarding.permNotificationsWhy' },
  { key: 'camera', icon: Camera, title: 'onboarding.permCamera', why: 'onboarding.permCameraWhy' },
  { key: 'microphone', icon: Mic, title: 'onboarding.permMicrophone', why: 'onboarding.permMicrophoneWhy' },
  // Android 14+ only: incoming calls over the lock screen
  ...(needsFullScreenPermission() ? [{ key: 'fullScreen' as const, icon: PhoneIncoming, title: 'onboarding.permFullScreen' as const, why: 'onboarding.permFullScreenWhy' as const }] : []),
];

/** One-time onboarding step (after sign-in / profile setup): every permission in one place, each with a one-line
 *  reason. */
export default function Permissions() {
  const { state } = useApp();
  const contacts = useContacts();
  const [status, setStatus] = useState<Partial<Record<PermKey, PermState>>>({});
  const [busy, setBusy] = useState(false);
  const [askedFullScreen, setAskedFullScreen] = useState(false);

  // shown once: opening it counts (back / "Not now" / "Allow & Continue" all leave it done)
  useEffect(() => { void markPermissionsOnboardingDone(); }, []);

  // current answers — and again when coming back from the phone's Settings
  useEffect(() => {
    const read = () => void Promise.all(ITEMS.map(async (i) => [i.key, await checkPermission(i.key)] as const)).then((r) => setStatus(Object.fromEntries(r)));
    read();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') read(); });
    return () => sub.remove();
  }, []);

  const finish = async () => {
    await markPermissionsOnboardingDone();
    if (router.canGoBack()) router.back();
    else router.replace('/chats');
  };

  const allowAll = async () => {
    if (busy) return;
    setBusy(true);
    const next = { ...status };
    for (const i of ITEMS) {
      if (next[i.key] !== 'ask') continue; // granted, or blocked (Settings only)
      next[i.key] = await ask(i.key, contacts.ask);
      setStatus({ ...next });
    }
    // contacts just allowed: find friends in the background (offline → it runs later)
    if (next.contacts === 'granted' && state.live && contacts.enabled) void contacts.refresh().catch(() => {});
    setBusy(false);
    // full-screen calls are a Settings switch: open it once, and stay here so Continue follows on return
    if (next.fullScreen === 'blocked' && !askedFullScreen) {
      setAskedFullScreen(true);
      void ask('fullScreen', contacts.ask);
      return;
    }
    await finish();
  };

  const askOne = async (key: PermKey) => {
    const s = status[key];
    if (s === 'granted') return;
    if (s === 'blocked' && key !== 'fullScreen') return openAppSettings();
    const r = await ask(key, contacts.ask);
    setStatus((p) => ({ ...p, [key]: r }));
  };

  const allGranted = ITEMS.every((i) => status[i.key] === 'granted');

  return (
    <Screen>
      <ScrollView contentContainerStyle={{ padding: 24, paddingBottom: 16 }}>
        <View style={{ width: 64, height: 64, borderRadius: 20, backgroundColor: colors.accentTint, alignItems: 'center', justifyContent: 'center' }}>
          <ShieldCheck size={32} color={colors.accentText} />
        </View>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 24, marginTop: 18 }}>{t('onboarding.setUpPingUp')}</AppText>
        <AppText color={colors.textSecondary} style={{ marginTop: 6, lineHeight: 21 }}>
          {t('onboarding.permIntro')}
        </AppText>

        <View style={{ marginTop: 20, gap: 4 }}>
          {ITEMS.map((i) => {
            const s = status[i.key];
            const Icon = i.icon;
            return (
              <Pressable
                key={i.key}
                onPress={() => void askOne(i.key)}
                accessibilityRole="button"
                accessibilityLabel={t('onboarding.permA11y', { name: t(i.title), state: t(s === 'granted' ? 'onboarding.permStateAllowed' : s === 'blocked' ? 'onboarding.permStateBlocked' : 'onboarding.permStateNotYet') })}
                style={({ pressed }) => ({ flexDirection: 'row', gap: 14, paddingVertical: 12, paddingHorizontal: 8, borderRadius: 14, backgroundColor: pressed ? colors.raised : 'transparent' })}
              >
                <View style={{ width: 42, height: 42, borderRadius: 21, backgroundColor: colors.raised, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon size={20} color={colors.text} />
                </View>
                <View style={{ flex: 1 }}>
                  <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
                    <AppText style={{ fontFamily: fonts.semibold, fontSize: 16, flex: 1 }}>{t(i.title)}</AppText>
                    {s === 'granted' ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <Check size={15} color={colors.success} />
                        <AppText variant="caption" color={colors.success}>{t('onboarding.allowed')}</AppText>
                      </View>
                    ) : s === 'blocked' ? (
                      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}>
                        <SettingsIcon size={14} color={colors.accentText} />
                        <AppText variant="caption" style={{ fontFamily: fonts.semibold }} color={colors.accentText}>{t('onboarding.openSettings')}</AppText>
                      </View>
                    ) : null}
                  </View>
                  <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18, marginTop: 2 }}>{t(i.why)}</AppText>
                </View>
              </Pressable>
            );
          })}
        </View>
      </ScrollView>
      <View style={{ paddingHorizontal: 24, gap: 6 }}>
        <Button title={allGranted ? t('common.continue') : busy ? t('onboarding.asking') : t('onboarding.allowContinue')} disabled={busy} onPress={() => void (allGranted ? finish() : allowAll())} />
        {!allGranted ? <Button title={t('common.notNow')} variant="text" disabled={busy} onPress={() => void finish()} /> : null}
      </View>
      <BottomInset />
    </Screen>
  );
}
