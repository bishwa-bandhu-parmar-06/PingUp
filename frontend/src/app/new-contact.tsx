import React, { useMemo, useState } from 'react';
import { ActivityIndicator, KeyboardAvoidingView, Pressable, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AtSign, NotebookPen, Phone, User } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog } from '@/components/Sheets';
import { nav } from '@/lib/nav';
import { normalizeE164, prettyE164 } from '@/lib/phone';
import { openNewContact } from '@/lib/phoneContactsApp';
import { cleanUsername, contactNameProblem } from '@/lib/newContact';
import { useContacts } from '@/lib/useContacts';
import { useNumberLookup } from '@/lib/useNumberLookup';
import { useUsernameLookup } from '@/lib/useUsernameLookup';
import { getPerson } from '@/data/people';
import type { UserId } from '@/data/types';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { EmojiField } from '@/components/EmojiInput';

/** "New contact": first / last name, country code + number (with "is on PingUp" as you type), optional username /
 *  note. */
export default function NewContact() {
  const { phone: prefill, name: prefillName } = useLocalSearchParams<{ phone?: string; name?: string }>();
  const { state, toast, openChatWith } = useApp();
  const contacts = useContacts();
  // "Add to contacts" from a group: their PingUp name, split into first / last
  const [first, setFirst] = useState(() => (prefillName ?? '').trim().split(/\s+/)[0]?.slice(0, 60) ?? '');
  const [last, setLast] = useState(() => (prefillName ?? '').trim().split(/\s+/).slice(1).join(' ').slice(0, 60));
  const [code, setCode] = useState('91');
  const [number, setNumber] = useState(() => (prefill ? prefill.replace(/^\+91/, '').replace(/[^\d ]/g, '').trim() : ''));
  const [saving, setSaving] = useState(false);
  const [tried, setTried] = useState(false);
  const [note, setNote] = useState('');
  const [usernameRaw, setUsernameRaw] = useState('');
  const [showUsername, setShowUsername] = useState(false);
  const [showNote, setShowNote] = useState(false);
  /** saved, and they're on PingUp: offer the chat */
  const [offer, setOffer] = useState<{ userId: UserId; name: string } | null>(null);

  const digits = number.replace(/\D/g, '');
  const cc = code.replace(/\D/g, '');
  const e164 = useMemo(() => (digits ? normalizeE164(`+${cc}${digits.replace(/^0+/, '')}`) : undefined), [cc, digits]);
  const hit = useNumberLookup(e164);
  const uname = cleanUsername(usernameRaw);
  const userHit = useUsernameLookup(uname.problem ? '' : uname.value);
  const nameProblem = contactNameProblem(first, last);
  const numberProblem = !digits ? 'Enter a phone number' : !cc ? 'Enter a country code' : !e164 ? 'Check the number' : '';
  const save = async () => {
    setTried(true);
    if (nameProblem || numberProblem || uname.problem || !e164 || saving) return;
    setSaving(true);
    const name = `${first.trim()} ${last.trim()}`.trim();
    const notes = [note.trim(), uname.value ? `PingUp: @${uname.value}` : ''].filter(Boolean).join('\n');
    const result = await openNewContact({ phone: e164, name, notes });
    if (result !== 'saved') {
      setSaving(false);
      if (result === 'unavailable') toast('Couldn’t open your phone’s Contacts app');
      return; // cancelled there: the form stays as it was
    }
    // pick the new contact up so they appear in Select contact
    if (state.live && contacts.enabled) await contacts.refresh().catch(() => {});
    setSaving(false);
    toast('Contact saved');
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

          {e164 ? <AppText variant="caption" color={colors.textTertiary} style={{ marginLeft: 44 }}>Saved as {prettyE164(e164)}</AppText> : null}
        </ScrollView>
        <View style={{ paddingHorizontal: 20, paddingBottom: 12, paddingTop: 8 }}>
          <Button title={saving ? 'Opening Contacts…' : 'Save to phone contacts'} onPress={() => void save()} disabled={saving} />
          <BottomInset />
        </View>
      </KeyboardAvoidingView>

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
