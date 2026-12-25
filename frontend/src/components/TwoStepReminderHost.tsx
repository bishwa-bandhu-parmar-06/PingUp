import React, { useEffect, useRef, useState } from 'react';
import { AppState, KeyboardAvoidingView, Modal, StyleSheet, View } from 'react-native';
import { ShieldCheck } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button } from '@/components/Controls';
import { TwoStepPinField } from '@/components/TwoStepPinField';
import { useAppLock } from '@/lib/appLock';
import { useGroupCall } from '@/lib/groupCall';
import { clearReminder, loadReminder, saveReminder } from '@/lib/twoStep';
import { reminderDue, reminderPassed, reminderSnoozed, reminderStart } from '@/lib/twoStepCore';
import { ApiError, api, auth, errorText, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** Now and then asks for the two-step PIN so it isn't forgotten (3 days, then 1 week, 2 weeks, monthly; kept on
 *  this phone). Wrong answers count toward the same server lockout as sign-in. */
export function TwoStepReminderHost() {
  const { state, callControls, toast } = useApp();
  const app = useAppLock();
  const group = useGroupCall();
  const inCall = !!state.activeCall || !!state.incomingCall || !!group.room || !!group.incoming;
  const signedIn = isApiConfigured && state.live && !!callControls.myId;
  const [owner, setOwner] = useState<string | null>(null);
  const [pin, setPin] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [help, setHelp] = useState(false);
  const checking = useRef(false);

  useEffect(() => {
    if (!signedIn) return;
    const check = async () => {
      if (checking.current) return;
      checking.current = true;
      try {
        const id = await api.currentUserId();
        // a different account signed in: never ask for the previous one's PIN
        setOwner((o) => (o === id ? o : null));
        if (!id) return;
        const saved = await loadReminder(id);
        if (saved && !reminderDue(saved, Date.now())) return;
        // only now ask the server: is two-step on at all?
        const st = await auth.twoStepStatus();
        if (!st.enabled) { if (saved) await clearReminder(id); return; }
        if (!saved) { await saveReminder(id, reminderStart(Date.now())); return; }
        setOwner(id);
      } catch { /* offline: try on the next return to the app */ } finally {
        checking.current = false;
      }
    };
    void check();
    const sub = AppState.addEventListener('change', (s) => { if (s === 'active') void check(); });
    return () => sub.remove();
  }, [signedIn]);

  // never on top of the App lock pad or a call (it comes back after the call)
  if (inCall || !owner || !signedIn || !app.ready || app.locked || app.covered) return null;

  const close = () => { setOwner(null); setPin(''); setError(null); setHelp(false); };
  const snooze = async () => {
    const saved = await loadReminder(owner);
    await saveReminder(owner, reminderSnoozed(saved ?? reminderStart(Date.now()), Date.now()));
    close();
  };
  const submit = async () => {
    if (pin.length !== 6 || busy) return;
    setBusy(true);
    setError(null);
    try {
      await auth.confirmTwoStepPin(pin);
      const saved = await loadReminder(owner);
      await saveReminder(owner, reminderPassed(saved ?? reminderStart(Date.now()), Date.now()));
      toast(t('misc.tsCorrect'));
      close();
    } catch (e) {
      setPin('');
      if (e instanceof ApiError && e.code === 'two_step_off') { await clearReminder(owner); close(); return; }
      const left = e instanceof ApiError ? Number(e.details?.attemptsLeft) : NaN;
      setError(e instanceof ApiError && e.code === 'invalid_pin' && Number.isFinite(left) ? t('misc.tsWrong', { count: left }) : errorText(e, t('misc.tsCheckFailed')));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Modal visible transparent animationType="fade" statusBarTranslucent navigationBarTranslucent onRequestClose={() => void snooze()}>
      <KeyboardAvoidingView behavior="padding" style={{ flex: 1 }}>
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 24 }}>
          <View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.72)' }]} />
          <View accessibilityViewIsModal style={{ width: '100%', maxWidth: 380, backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border, padding: 22, gap: 12 }}>
            <View style={{ alignItems: 'center' }}><ShieldCheck size={34} color={colors.accentText} /></View>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 17, textAlign: 'center' }}>{t('misc.tsTitle')}</AppText>
            {help ? (
              <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19 }}>
                {t('misc.tsHelp')}
              </AppText>
            ) : (
              <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 19, textAlign: 'center' }}>{t('misc.tsWhy')}</AppText>
            )}
            <TwoStepPinField value={pin} onChange={(p) => { setPin(p); setError(null); }} onSubmit={() => void submit()} autoFocus editable={!busy} />
            <FormError text={error} />
            <Button title={busy ? t('misc.tsChecking') : t('misc.tsCheck')} disabled={busy || pin.length !== 6} onPress={() => void submit()} />
            <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}>
              <Button title={t('misc.tsForgot')} variant="text" onPress={() => setHelp(true)} />
              <Button title={t('common.notNow')} variant="text" onPress={() => void snooze()} />
            </View>
          </View>
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}
