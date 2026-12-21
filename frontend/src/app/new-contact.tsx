import React, { useEffect, useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { getPermissionsAsync } from 'expo-contacts';
import { AtSign, CardSim, Check, CloudUpload, NotebookPen, Phone, Smartphone, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { canChooseAccount, getSyncAccounts, requestContactsPermission, saveDeviceContact } from '@/lib/deviceContacts';
import { nav } from '@/lib/nav';
import { normalizeE164, prettyE164 } from '@/lib/phone';
import { cleanUsername, contactNameProblem, defaultTarget, PHONE_ONLY, savedToast, saveTargets, syncToText, type DefaultSave, type SaveTarget } from '@/lib/saveAccounts';
import { useContacts } from '@/lib/useContacts';
import { useNumberLookup } from '@/lib/useNumberLookup';
import { useUsernameLookup } from '@/lib/useUsernameLookup';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { EmojiField } from '@/components/EmojiInput';

/**
 * PingUp's own "New contact" (instead of the phone's Contacts app): first / last name, country code +
 * number, optional username / note, and "Sync to" — the account the phone syncs contacts to (Google, Samsung, SIM…) or this phone
 * only. Saved into the phone's address book, then contacts re-sync so they show up on PingUp.
 */
export default function NewContact() {
  const { phone: prefill, name: prefillName } = useLocalSearchParams<{ phone?: string; name?: string }>();
  const { state, toast, openChatWith } = useApp();
  const contacts = useContacts();
  // "Add to contacts" from a group: their PingUp name, split into first / last
  const [first, setFirst] = useState(() => (prefillName ?? '').trim().split(/\s+/)[0]?.slice(0, 60) ?? '');
  const [last, setLast] = useState(() => (prefillName ?? '').trim().split(/\s+/).slice(1).join(' ').slice(0, 60));
  const [code, setCode] = useState('91');
  const [number, setNumber] = useState(() => (prefill ? prefill.replace(/^\+91/, '').replace(/[^\d ]/g, '').trim() : ''));
  const [targets, setTargets] = useState<SaveTarget[]>([PHONE_ONLY]);
  const [target, setTarget] = useState<SaveTarget | null>(null);
  const [picking, setPicking] = useState(false);
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [note, setNote] = useState('');
  const [usernameRaw, setUsernameRaw] = useState('');
  const [showUsername, setShowUsername] = useState(false);
  const [showNote, setShowNote] = useState(false);
  /** contacts access was refused: explain, offer Settings */
  const [denied, setDenied] = useState(false);
  /** saved, and they're on PingUp: offer the chat */
  const [offer, setOffer] = useState<{ userId: UserId; name: string } | null>(null);

  const [phoneDefault, setPhoneDefault] = useState<DefaultSave | null>(null);
  const loadAccounts = async () => {
    const r = await getSyncAccounts();
    const list = saveTargets(r.accounts);
    setTargets(list);
    setPhoneDefault(r.default);
    // preselect where the phone's Contacts app saves new contacts
    setTarget((t) => (t && list.some((x) => x.key === t.key) ? t : defaultTarget(list, r.default)));
  };
  // already allowed: show the right "Save to" (Google account) straight away; otherwise ask on Save / Save to
  useEffect(() => {
    let off = false;
    void getPermissionsAsync().then((p) => {
      if (!off && p.granted) void loadAccounts();
    }).catch(() => {});
    return () => { off = true; };
  }, []);

  const digits = number.replace(/\D/g, '');
  const cc = code.replace(/\D/g, '');
  const e164 = useMemo(() => (digits ? normalizeE164(`+${cc}${digits.replace(/^0+/, '')}`) : undefined), [cc, digits]);
  const hit = useNumberLookup(e164);
  const uname = cleanUsername(usernameRaw);
  const userHit = useUsernameLookup(uname.problem ? '' : uname.value);
  const nameProblem = contactNameProblem(first, last);
  const numberProblem = !digits ? 'Enter a phone number' : !cc ? 'Enter a country code' : !e164 ? 'Check the number' : '';
  const chosen = target ?? defaultTarget(targets, phoneDefault);
  const isPhoneDefault = (t: SaveTarget) => t.key === defaultTarget(targets, phoneDefault).key && !!phoneDefault && phoneDefault.state !== 'unknown';

  /** READ + WRITE_CONTACTS; on a refusal explain why and offer Settings */
  const allowed = async () => {
    const p = await requestContactsPermission();
    if (!p.granted) setDenied(true);
    return p.granted;
  };

  const openPicker = async () => {
    if (!(await allowed())) return;
    await loadAccounts();
    setPicking(true);
  };

  const save = async () => {
    setTried(true);
    if (nameProblem || numberProblem || uname.problem || !e164 || saving) return;
    if (!(await allowed())) return;
    setSaving(true);
    try {
      await saveDeviceContact({ givenName: first, familyName: last, phone: e164, account: chosen.account, note, username: uname.value });
    } catch {
      setSaving(false);
      return toast('Couldn’t save the contact — try again');
    }
    const name = `${first.trim()} ${last.trim()}`.trim();
    // pick the new contact up so they appear in Select contact
    if (state.live && contacts.enabled) await contacts.refresh().catch(() => {});
    setSaving(false);
    toast(savedToast(chosen));
    // on PingUp (by number, else by username): offer the 1-to-1 chat
    const userId = hit?.state === 'found' ? hit.userId : userHit ?? undefined;
    if (userId) return setOffer({ userId, name: name || getPerson(userId).name });
    nav.back();
  };

  const openChat = async () => {
    const o = offer;
    setOffer(null);
    const chatId = o ? await openChatWith(o.userId).catch(() => undefined) : undefined;
    if (chatId) return nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
    nav.back();
  };

  const status = (() => {
    if (!e164 || !hit) return null;
    switch (hit.state) {
      case 'searching': return { text: 'Checking PingUp…', color: colors.textSecondary, spin: true };
      case 'found': return { text: 'This phone number is on PingUp', color: colors.accentText };
      case 'self': return { text: 'This is your own number', color: colors.textSecondary };
      case 'invite': return { text: 'This phone number isn’t on PingUp yet', color: colors.textSecondary };
      default: return null;
    }
  })();

  return (
    <Screen>
      <Header title="New contact" />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, gap: 18 }}>
          <Row icon={User}>
            <View style={{ gap: 12 }}>
              <EmojiField placeholder="First name" value={first} onChangeText={setFirst} autoFocus autoCapitalize="words" autoComplete="name-given" maxLength={60} returnKeyType="next" />
              <EmojiField placeholder="Last name" value={last} onChangeText={setLast} autoCapitalize="words" autoComplete="name-family" maxLength={60}
                hint={tried && nameProblem ? <AppText variant="caption" color={colors.danger}>{nameProblem}</AppText> : undefined} />
            </View>
          </Row>

          <Row icon={Phone}>
            <View style={{ flexDirection: 'row', gap: 10 }}>
              <View style={{ width: 92 }}>
                <Field label="Country" value={`+${cc}`} onChangeText={(t) => setCode(t.replace(/\D/g, '').slice(0, 4))} keyboardType="phone-pad" maxLength={5} accessibilityLabel="Country code" />
              </View>
              <View style={{ flex: 1 }}>
                <Field label="Phone" placeholder="98765 43210" value={number} onChangeText={(t) => setNumber(t.replace(/[^\d ]/g, ''))} keyboardType="phone-pad" autoComplete="tel" maxLength={18} />
              </View>
            </View>
            {tried && numberProblem ? (
              <AppText variant="caption" color={colors.danger} style={{ marginTop: 6 }}>{numberProblem}</AppText>
            ) : status ? (
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 8 }}>
                {status.spin ? <ActivityIndicator size="small" color={colors.textSecondary} /> : null}
                <AppText variant="caption" color={status.color}>{status.text}</AppText>
              </View>
            ) : null}
          </Row>

          {showUsername ? (
            <Row icon={AtSign}>
              <Field placeholder="PingUp username (optional)" value={usernameRaw} onChangeText={(t) => setUsernameRaw(t.replace(/\s/g, '').slice(0, 25))}
                autoCapitalize="none" autoCorrect={false} autoFocus maxLength={25}
                hint={tried && uname.problem ? <AppText variant="caption" color={colors.danger}>{uname.problem}</AppText>
                  : userHit ? <AppText variant="caption" color={colors.accentText}>@{uname.value} is on PingUp</AppText>
                  : userHit === null ? <AppText variant="caption" color={colors.textSecondary}>No PingUp user with this username</AppText> : undefined} />
            </Row>
          ) : null}
          {showNote ? (
            <Row icon={NotebookPen}>
              <Field placeholder="Note (optional)" value={note} onChangeText={setNote} multiline autoFocus maxLength={500} />
            </Row>
          ) : null}
          {!showUsername || !showNote ? (
            <View style={{ marginLeft: 44, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {!showUsername ? <AddChip icon={AtSign} label="Add username" onPress={() => setShowUsername(true)} /> : null}
              {!showNote ? <AddChip icon={NotebookPen} label="Add note" onPress={() => setShowNote(true)} /> : null}
            </View>
          ) : null}

          <View style={{ marginLeft: 44 }}>
            <AppText variant="caption" color={colors.textSecondary}>Sync to</AppText>
            <Pressable onPress={() => void openPicker()} accessibilityRole="button" accessibilityLabel={`Sync to ${syncToText(chosen)}`} accessibilityHint="Choose the account to save this contact to"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 6, paddingBottom: 8, borderBottomWidth: 1, borderBottomColor: colors.borderStrong, opacity: pressed ? 0.6 : 1 })}>
              <AppText style={{ flex: 1, minWidth: 0, fontSize: 16 }} numberOfLines={1} ellipsizeMode="tail">{syncToText(chosen)}</AppText>
              <AppText color={colors.textSecondary} style={{ fontSize: 14 }} accessibilityElementsHidden importantForAccessibility="no">▾</AppText>
            </Pressable>
          </View>

          {e164 ? <AppText variant="caption" color={colors.textTertiary} style={{ marginLeft: 44 }}>Saved as {prettyE164(e164)}</AppText> : null}
        </ScrollView>
        <View style={{ paddingHorizontal: 20, paddingBottom: 12, paddingTop: 8 }}>
          <Button title={saving ? 'Saving…' : 'Save'} onPress={() => void save()} disabled={saving} />
          <BottomInset />
        </View>
      </KeyboardAvoidingView>

      <BottomSheet visible={picking} onClose={() => setPicking(false)} title="Sync to">
        <View style={{ paddingBottom: 8 }}>
          {targets.map((t) => {
            const on = t.key === chosen.key;
            const Icon = t.sim ? CardSim : t.account ? CloudUpload : Smartphone;
            return (
              <Pressable key={t.key} onPress={() => { setTarget(t); setPicking(false); }} accessibilityRole="radio" accessibilityState={{ checked: on }}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}>
                <Icon size={22} color={colors.textSecondary} />
                <View style={{ flex: 1, minWidth: 0 }}>
                  <AppText style={{ fontSize: 16 }} numberOfLines={1}>{t.label}</AppText>
                  {t.detail ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={1}>{t.detail}</AppText> : null}
                  {isPhoneDefault(t) ? <AppText variant="caption" color={colors.accentText}>Default on this phone</AppText> : null}
                </View>
                {on ? <Check size={20} color={colors.accentText} /> : null}
              </Pressable>
            );
          })}
          {!canChooseAccount() ? (
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 8 }}>
              Update PingUp to save straight to your Google or Samsung account. Until then contacts go to your phone’s default account.
            </AppText>
          ) : null}
        </View>
      </BottomSheet>

      <ConfirmDialog visible={denied} title="Allow contacts access"
        message="PingUp needs access to your contacts to save this contact to your phone and Google account. You can turn it on in Settings › Permissions › Contacts."
        confirmLabel="Open Settings" destructive={false}
        onConfirm={() => { setDenied(false); contacts.openSettings(); }} onCancel={() => setDenied(false)} />

      <ConfirmDialog visible={!!offer} title={`${offer?.name ?? ''} is on PingUp`}
        message="Start an end-to-end encrypted chat now?"
        confirmLabel="Message" destructive={false}
        onConfirm={() => void openChat()} onCancel={() => { setOffer(null); nav.back(); }} />
    </Screen>
  );
}

function Row({ icon: Icon, children }: { icon: React.ComponentType<{ size?: number; color?: string }>; children: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', gap: 16 }}>
      <View style={{ width: 28, paddingTop: 14, alignItems: 'center' }}>
        <Icon size={22} color={colors.textSecondary} />
      </View>
      <View style={{ flex: 1, minWidth: 0 }}>{children}</View>
    </View>
  );
}

function AddChip({ icon: Icon, label, onPress }: { icon: React.ComponentType<{ size?: number; color?: string }>; label: string; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button"
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingHorizontal: 16, paddingVertical: 10, borderRadius: 999, borderWidth: 1, borderColor: colors.border, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <Icon size={18} color={colors.accentText} />
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>{label}</AppText>
    </Pressable>
  );
}
