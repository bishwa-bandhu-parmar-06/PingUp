import React, { useCallback, useEffect, useState } from 'react';
import { View } from 'react-native';
import { ChevronRight, Fingerprint, Pencil, Trash2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { FormError } from '@/components/AuthBits';
import { Button, Card, Field, Row, SectionLabel } from '@/components/Controls';
import { ReauthFields, emptyReauth, reauthError, reauthProof, type ReauthValue } from '@/components/ReauthFields';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { fmtDate, t } from '@/i18n';
import { useFlightLock } from '@/lib/flightLock';
import { createPasskey, isPasskeyCancel, passkeysSupported } from '@/lib/passkeys';
import { auth, errorText } from '@/services/api';
import type { PasskeyInfo } from '@/services/api/auth';
import { useApp } from '@/store/AppStore';
import { colors } from '@/theme';

const day = (iso: string | null) => (iso ? fmtDate(Date.parse(iso), { dateStyle: 'medium' }) : null);

/** Sign-in methods › Passkeys: add one with the phone's screen lock, see and remove them. Only public keys reach
 *  the server. */
export function PasskeysCard() {
  const { toast } = useApp();
  const lock = useFlightLock();
  const [list, setList] = useState<PasskeyInfo[] | null>(null);
  const [busy, setBusy] = useState(false);
  const [removing, setRemoving] = useState<PasskeyInfo | null>(null);
  const [editing, setEditing] = useState<PasskeyInfo | null>(null);
  const [name, setName] = useState('');
  const [loadFailed, setLoadFailed] = useState(false);
  // adding one asks "Confirm it's you" first (password or emailed code)
  const [asking, setAsking] = useState(false);
  const [proof, setProof] = useState<ReauthValue>(emptyReauth);
  const [authError, setAuthError] = useState<string | null>(null);
  const load = useCallback(async () => { setList((await auth.passkeys()).passkeys); }, []);
  useEffect(() => {
    let alive = true;
    auth.passkeys().then((r) => { if (alive) setList(r.passkeys); }, () => { if (alive) { setList([]); setLoadFailed(true); } });
    return () => { alive = false; };
  }, []);
  if (!passkeysSupported()) return null;

  const startAdd = () => { setProof((p) => ({ ...emptyReauth, mode: p.mode })); setAuthError(null); setAsking(true); };
  const add = () => lock.run(async () => {
    const p = reauthProof(proof);
    if (!p) { setAuthError(proof.mode === 'password' ? t('security.enterPassword') : t('security.enterCode')); return; }
    setAsking(false);
    setBusy(true);
    try {
      await createPasskey(p, t('misc.passkeyDefaultName'));
      toast(t('accountExtras.passkeyAdded'));
      await load();
    } catch (e) {
      const why = reauthError(e, proof);
      if (why) { setAuthError(why); setAsking(true); }
      else if (!isPasskeyCancel(e)) toast(errorText(e, t('accountExtras.couldntAddPasskey')));
    } finally {
      setBusy(false);
    }
  });
  const remove = (p: PasskeyInfo) => lock.run(async () => {
    setRemoving(null);
    try {
      await auth.deletePasskey(p.id);
      toast(t('accountExtras.passkeyRemoved'));
      await load();
    } catch (e) {
      toast(errorText(e, t('accountExtras.couldntRemove')));
    }
  });

  const rename = (p: PasskeyInfo) => lock.run(async () => {
    const next = name.trim();
    setEditing(null);
    if (!next || next === p.name) return;
    try {
      await auth.renamePasskey(p.id, next);
      await load();
    } catch (e) {
      toast(errorText(e, t('accountExtras.couldntRename')));
    }
  });

  return (
    <>
      <SectionLabel>{t('accountExtras.passkeys')}</SectionLabel>
      <Card>
        {(list ?? []).map((p) => (
          <Row
            key={p.id} icon={Fingerprint} title={p.name}
            subtitle={p.lastUsedAt
              ? t('accountExtras.passkeyAddedUsed', { date: day(p.createdAt) ?? '', used: day(p.lastUsedAt) ?? '' })
              : t('accountExtras.passkeyAddedOn', { date: day(p.createdAt) ?? '' })}
            right={<ChevronRight size={18} color={colors.textSecondary} />}
            onPress={() => { setName(p.name); setEditing(p); }}
          />
        ))}
        <View style={{ padding: 16, gap: 10 }}>
          {loadFailed ? (
            <AppText variant="caption" color={colors.danger} accessibilityRole="button" onPress={() => { setLoadFailed(false); void load().catch(() => setLoadFailed(true)); }}>
              {t('errors.passkeysLoadFailed')}
            </AppText>
          ) : null}
          <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}>
            {t('accountExtras.passkeysIntro')}
          </AppText>
          <Button title={busy ? t('accountExtras.adding') : t('accountExtras.addPasskey')} variant="secondary" icon={Fingerprint} disabled={busy || list === null} onPress={startAdd} />
        </View>
      </Card>
      <BottomSheet visible={asking} onClose={() => setAsking(false)} title={t('accountExtras.addPasskey')}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          <ReauthFields value={proof} onChange={(v) => { setProof(v); setAuthError(null); }} editable={!busy} />
          <FormError text={authError} />
          <Button title={t('common.continue')} onPress={add} disabled={busy || !reauthProof(proof)} />
        </View>
      </BottomSheet>
      <BottomSheet visible={!!editing} onClose={() => setEditing(null)} title={t('accountExtras.passkey')}>
        <View style={{ paddingHorizontal: 16, paddingBottom: 16, gap: 12 }}>
          <Field icon={Pencil} placeholder={t('accountExtras.name')} value={name} onChangeText={setName} maxLength={64} autoCorrect={false} />
          <Button title={t('accountExtras.saveName')} onPress={() => editing && rename(editing)} disabled={!name.trim()} />
          <Button title={t('accountExtras.removePasskey')} variant="danger" icon={Trash2} onPress={() => { const p = editing; setEditing(null); setRemoving(p); }} />
        </View>
      </BottomSheet>
      <ConfirmDialog
        visible={!!removing}
        title={t('accountExtras.removePasskeyQ')}
        message={t('accountExtras.removePasskeyBody')}
        confirmLabel={t('common.remove')}
        onConfirm={() => removing && remove(removing)}
        onCancel={() => setRemoving(null)}
      />
    </>
  );
}
