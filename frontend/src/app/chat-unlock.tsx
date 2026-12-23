import React, { useCallback, useEffect, useRef, useState } from 'react';
import { ScrollView, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { Fingerprint, KeyRound, LockKeyhole } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { authenticateWithDevice, chatLock, deviceLockAvailable, lockSession, useChatLock } from '@/lib/chatLock';
import { secretProblem } from '@/lib/chatLockCore';
import { FREE_ATTEMPTS } from '@/lib/pinLockout';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** wrong secret codes: 5 tries, then a pause that doubles each time (kept in the keystore — see chatLock.checkSecret) */
const formatWait = (ms: number) => (ms >= 60_000 ? `${Math.ceil(ms / 60_000)} min` : `${Math.ceil(ms / 1000)} s`);

/** Chat lock check. Asks the phone's own lock (fingerprint / face, or its PIN / pattern / password); a phone
 *  without a screen lock uses PingUp's secret code instead (created here the first time). */
export default function ChatUnlock() {
  const p = useLocalSearchParams<{ then?: string; lock?: string; unlock?: string }>();
  const lock = safeId(p.lock);
  const unlock = safeId(p.unlock);
  const then = p.then === 'locked' || p.then === 'settings' ? p.then : safeId(p.then);
  const { toast } = useApp();
  const { hasSecret } = useChatLock();
  const [device, setDevice] = useState<boolean | null>(null);
  const [useCode, setUseCode] = useState(false);
  const [code, setCode] = useState('');
  const [confirm, setConfirm] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const done = useRef(false);

  const title = lock ? 'Lock this chat' : unlock ? 'Unlock this chat' : then === 'settings' ? 'Chat lock settings' : 'Locked chats';

  const success = useCallback(() => {
    if (done.current) return;
    done.current = true;
    lockSession.markUnlocked();
    if (lock) { chatLock.setLocked(lock, true); toast('Chat locked — find it in Locked chats at the top of your chats'); }
    if (unlock) { chatLock.setLocked(unlock, false); toast('Chat unlocked — it’s back in your chat list'); }
    // nothing locked is about to show (a chat screen still open under this one takes its own hold)
    if (!then || then === 'settings') setTimeout(() => lockSession.relockIfIdle(), 1000);
    if (then === 'locked') return router.replace('/locked-chats');
    if (then === 'settings') return router.replace('/chat-lock-settings');
    if (then) return router.replace({ pathname: '/chat/[id]', params: { id: then } });
    if (router.canGoBack()) router.back(); else router.replace('/chats');
  }, [lock, unlock, then, toast]);

  const askDevice = useCallback(async () => {
    const r = await authenticateWithDevice(lock ? 'Lock this chat' : unlock ? 'Unlock this chat' : 'Open locked chats');
    if (r === 'ok') success();
    else if (r === 'unavailable') setDevice(false);
  }, [lock, unlock, success]);

  // `askDevice` changes with every app state change (it uses `toast`): the automatic prompt below must
  // still run only once, not again over the one already showing
  const askRef = useRef(askDevice);
  useEffect(() => { askRef.current = askDevice; }, [askDevice]);
  // which check this phone can do — and start it straight away (once)
  useEffect(() => {
    let cancelled = false;
    void deviceLockAvailable().then((ok) => {
      if (cancelled) return;
      setDevice(ok);
      if (ok) void askRef.current();
    });
    return () => { cancelled = true; };
  }, []);

  const creating = device === false && !hasSecret;
  const showCode = device === false || useCode;

  const submitCode = async () => {
    if (busy) return;
    setError('');
    if (creating) {
      const problem = secretProblem(code, confirm);
      if (problem) return setError(problem);
      setBusy(true);
      try {
        await chatLock.setSecret(code);
        setCode(''); setConfirm('');
        success();
      } catch {
        setError('Couldn’t save the code — try again');
      } finally {
        setBusy(false);
      }
      return;
    }
    setBusy(true);
    try {
      const r = await chatLock.checkSecret(code);
      setCode('');
      if (r.ok) { success(); return; }
      const wait = r.lockout.lockedUntil - Date.now();
      if (wait > 0) setError(`Too many tries — wait ${formatWait(wait)}`);
      else {
        const left = FREE_ATTEMPTS - r.lockout.failures;
        setError(`Wrong code · ${left} ${left === 1 ? 'try' : 'tries'} left`);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Screen>
      <Header title={title} />
      <ScrollView contentContainerStyle={{ padding: 24, gap: 14 }} keyboardShouldPersistTaps="handled">
        <View style={{ alignItems: 'center', gap: 12, marginTop: 12 }}>
          <View style={{ width: 72, height: 72, borderRadius: 36, backgroundColor: colors.accentTint, alignItems: 'center', justifyContent: 'center' }}>
            <LockKeyhole size={32} color={colors.accentText} />
          </View>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 18, textAlign: 'center' }}>
            {creating ? 'Create a secret code' : showCode ? 'Enter your secret code' : 'Confirm it’s you'}
          </AppText>
          <AppText color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 20 }}>
            {device === null ? 'Checking this phone’s lock…'
              : creating ? 'This phone has no screen lock. Create a secret code to lock chats — you’ll type it to open them. It stays on this phone and isn’t backed up.'
                : showCode ? 'Type the secret code you set for locked chats.'
                  : 'Use your fingerprint, face or your phone’s screen lock.'}
          </AppText>
        </View>

        {showCode ? (
          <View style={{ gap: 10, marginTop: 8 }}>
            <Field password icon={KeyRound} placeholder={creating ? 'Secret code (4+ characters)' : 'Secret code'} value={code}
              onChangeText={(t) => { setCode(t); setError(''); }} autoCapitalize="none" autoCorrect={false} autoFocus editable={!busy}
              onSubmitEditing={creating ? undefined : () => void submitCode()} />
            {creating ? (
              <Field password icon={KeyRound} placeholder="Confirm secret code" value={confirm}
                onChangeText={(t) => { setConfirm(t); setError(''); }} autoCapitalize="none" autoCorrect={false} editable={!busy}
                onSubmitEditing={() => void submitCode()} />
            ) : null}
            {error ? <AppText color={colors.danger} style={{ fontSize: 13.5 }} accessibilityLiveRegion="polite">{error}</AppText> : null}
            <Button title={creating ? 'Save and continue' : busy ? 'Checking…' : 'Unlock'} disabled={busy || !code.trim()} onPress={() => void submitCode()} />
            {device ? <Button title="Use fingerprint or screen lock" variant="text" icon={Fingerprint} onPress={() => { setUseCode(false); void askDevice(); }} /> : null}
          </View>
        ) : device ? (
          <View style={{ gap: 8, marginTop: 8 }}>
            <Button title="Unlock" icon={Fingerprint} onPress={() => void askDevice()} />
            {hasSecret ? <Button title="Use secret code" variant="text" onPress={() => setUseCode(true)} /> : null}
          </View>
        ) : null}
      </ScrollView>
      <BottomInset />
    </Screen>
  );
}
