import React, { useState } from 'react';
import { Pressable, ScrollView, TextInput, View, useWindowDimensions } from 'react-native';
import { ShieldAlert } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, RadioRow, Toggle } from '@/components/Controls';
import { BottomSheet } from '@/components/Sheets';
import type { Message } from '@/data/types';
import { useFlightLock } from '@/lib/flightLock';
import { complianceApi, evidenceFrom, isServerId, REPORT_REASONS, type ReportReason } from '@/lib/legal';
import { nav } from '@/lib/nav';
import { api, ApiError, isApiConfigured } from '@/services/api';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

const legal = complianceApi(api);
/** "Include recent messages" attaches this many (what the reporter sees on screen, newest last). */
const RECENT = 5;

export interface ReportTarget {
  type: 'user' | 'message' | 'group';
  chatId?: string;
  /** the person reported (user / message reports) */
  userId?: string;
  /** shown in the title: a person's first name or the group's name */
  name: string;
  /** message report: the selected messages · user / group report: the chat's recent messages */
  messages?: Message[];
  /** reporting a status update: its id. `messages` is then that update, always attached */
  statusId?: string;
}

/** Report a person, a message (or several) or a group — the in-app grievance channel (IT Rules 2021) and Google
 *  Play's UGC requirement. */
export function ReportSheet({ target, onClose }: { target: ReportTarget | null; onClose: () => void }) {
  if (!target) return null;
  // a fresh form for every target (keyed, so no state carries over between reports)
  const key = `${target.type}:${target.chatId ?? ''}:${target.userId ?? ''}:${target.messages?.map((m) => m.id).join(',') ?? ''}`;
  return <ReportForm key={key} target={target} onClose={onClose} />;
}

function ReportForm({ target, onClose }: { target: ReportTarget; onClose: () => void }) {
  const app = useApp();
  const { height } = useWindowDimensions();
  const [reason, setReason] = useState<ReportReason | null>(null);
  const [details, setDetails] = useState('');
  const [includeRecent, setIncludeRecent] = useState(false);
  const [alsoBlock, setAlsoBlock] = useState(() => target.type !== 'group' && !(target.userId && app.state.blocked.includes(target.userId)));
  const [alsoExit, setAlsoExit] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const lock = useFlightLock();

  const isMessage = target.type === 'message';
  const isStatus = !!target.statusId;
  const attached = isMessage || isStatus ? target.messages ?? [] : includeRecent ? (target.messages ?? []).slice(-RECENT) : [];
  const title = isMessage ? `Report ${attached.length === 1 ? 'message' : `${attached.length} messages`}` : isStatus ? `Report ${target.name}’s status` : `Report ${target.name}`;
  const canBlock = target.type !== 'group' && !!target.userId && !app.state.blocked.includes(target.userId);

  const submit = () => lock.run(async () => {
    if (!reason || busy) return;
    setBusy(true);
    setError(null);
    try {
      let reference = '';
      if (isApiConfigured) {
        const myId = await api.currentUserId();
        const r = await legal.report({
          targetType: target.type,
          targetUserId: isServerId(target.userId) ? target.userId : undefined,
          chatId: isServerId(target.chatId) ? target.chatId : undefined,
          messageId: isStatus ? target.statusId!.slice(0, 80) : isMessage && attached.length === 1 ? String(attached[0].id).slice(0, 80) : undefined,
          reason,
          details: details.trim() || undefined,
          evidence: evidenceFrom(attached, myId),
        });
        reference = r.reference;
      }
      // follow-ups go through the app store so this phone's state matches the server
      if (alsoBlock && canBlock && target.userId) app.toggleBlock(target.userId);
      if (alsoExit && target.type === 'group' && target.chatId) app.exitGroup(target.chatId);
      app.toast(reference ? `Report ${reference} sent. We’ll acknowledge it within 24 hours.` : 'Report sent. Thanks for keeping PingUp safe.');
      onClose();
    } catch (e) {
      setError(e instanceof ApiError ? e.message : 'Couldn’t send the report — try again.');
    } finally {
      setBusy(false);
    }
  });

  return (
    <BottomSheet visible onClose={onClose} title={title}>
      <ScrollView style={{ maxHeight: height * 0.72 }} contentContainerStyle={{ paddingBottom: 8 }} keyboardShouldPersistTaps="handled">
        <View style={{ flexDirection: 'row', gap: 10, marginHorizontal: 20, marginBottom: 8, padding: 12, borderRadius: 14, backgroundColor: colors.surface }}>
          <ShieldAlert size={18} color={colors.accentText} />
          <AppText variant="caption" color={colors.textSecondary} style={{ flex: 1, lineHeight: 18 }}>
            {isMessage
              ? 'The selected messages are sent to PingUp from your phone so we can review them. Your chats stay end-to-end encrypted.'
              : isStatus
                ? 'This status update is sent to PingUp with your report. The person isn’t told who reported them.'
                : 'PingUp can’t read your chats. We only see what you send in this report. The person isn’t told who reported them.'}
          </AppText>
        </View>

        <AppText variant="overline" color={colors.textSecondary} style={{ marginHorizontal: 20, marginTop: 8 }}>Why are you reporting?</AppText>
        {REPORT_REASONS.map((r) => (
          <RadioRow key={r.value} label={r.label} sub={r.sub} selected={reason === r.value} onPress={() => setReason(r.value)} />
        ))}

        <View style={{ marginHorizontal: 20, marginTop: 10 }}>
          <TextInput
            value={details}
            onChangeText={(t) => setDetails(t.slice(0, 1000))}
            placeholder="Add details (optional)"
            placeholderTextColor={colors.textTertiary}
            multiline
            maxLength={1000}
            accessibilityLabel="Report details"
            style={{ minHeight: 72, maxHeight: 140, padding: 12, borderRadius: 14, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, color: colors.text, fontFamily: fonts.regular, fontSize: 15, textAlignVertical: 'top' }}
          />
        </View>

        {!isMessage && !isStatus && (target.messages?.length ?? 0) > 0 ? (
          <OptionRow label={`Include the last ${Math.min(RECENT, target.messages!.length)} messages`} sub="Sent from your phone so we can see what happened" value={includeRecent} onChange={setIncludeRecent} />
        ) : null}
        {canBlock ? <OptionRow label={`Also block ${target.name}`} sub="They won’t be able to message or call you" value={alsoBlock} onChange={setAlsoBlock} /> : null}
        {target.type === 'group' ? <OptionRow label="Also exit the group" value={alsoExit} onChange={setAlsoExit} /> : null}

        {error ? <AppText variant="caption" color={colors.danger} style={{ marginHorizontal: 20, marginTop: 8 }} accessibilityRole="alert">{error}</AppText> : null}
        <View style={{ marginHorizontal: 20, marginTop: 16, gap: 4 }}>
          <Button title={busy ? 'Sending…' : 'Send report'} variant="danger" disabled={!reason || busy || (isMessage && !attached.length)} onPress={submit} />
          <Pressable onPress={() => { onClose(); nav.push({ pathname: '/legal', params: { doc: 'guidelines' } }); }} hitSlop={6} accessibilityRole="link" style={{ alignSelf: 'center', paddingVertical: 10 }}>
            <AppText variant="label" color={colors.accentText}>Community guidelines</AppText>
          </Pressable>
        </View>
      </ScrollView>
    </BottomSheet>
  );
}

function OptionRow({ label, sub, value, onChange }: { label: string; sub?: string; value: boolean; onChange: (v: boolean) => void }) {
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityState={{ checked: value }} style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingVertical: 12 }}>
      <View style={{ flex: 1 }}>
        <AppText>{label}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText> : null}
      </View>
      <Toggle value={value} onChange={onChange} label={label} />
    </Pressable>
  );
}
