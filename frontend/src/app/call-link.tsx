import React, { useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Pressable, Share, View } from 'react-native';
import { router } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Copy, Link as LinkIcon, Phone, Share2, ShieldCheck, Trash2, Video, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Button, Toggle } from '@/components/Controls';
import { Radio } from '@/components/GroupBits';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { BottomSheet, ConfirmDialog } from '@/components/Sheets';
import { callInviteText, callLinkUrl } from '@/lib/callLinks';
import { requireOnline } from '@/lib/connectivity';
import { groupCall } from '@/lib/groupCall';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

interface Link { code: string; media: 'voice' | 'video'; requireApproval: boolean }

function Row({ icon: Icon, label, sub, onPress, danger, right }: { icon: LucideIcon; label: string; sub?: string; onPress?: () => void; danger?: boolean; right?: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole="button" style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 20, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.raised : 'transparent' })}>
      <Icon size={22} color={danger ? colors.danger : colors.textSecondary} />
      <View style={{ flex: 1 }}>
        <AppText style={{ fontSize: 16 }} color={danger ? colors.danger : colors.text}>{label}</AppText>
        {sub ? <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText> : null}
      </View>
      {right}
    </Pressable>
  );
}

/** Calls → "New call link": a link anyone on PingUp can open to join your call (up to 4 people). */
export default function CallLinkScreen() {
  const { state, callControls, toast } = useApp();
  const [link, setLink] = useState<Link | null>(null);
  const [typeOpen, setTypeOpen] = useState(false);
  const [pending, setPending] = useState<'voice' | 'video'>('video');
  const [confirmDelete, setConfirmDelete] = useState(false);
  const made = useRef(false);

  useEffect(() => {
    if (made.current) return;
    made.current = true;
    const port = callControls.group;
    if (!state.live || !port) { toast('Call links need the PingUp server'); router.back(); return; }
    // making a link needs the server: offline, say so once (same message as every other network action)
    if (!requireOnline()) { router.back(); return; }
    port.request<Link>('/calls/links', { method: 'POST', body: { media: 'video', requireApproval: false } })
      .then(setLink)
      .catch(() => { toast('Couldn’t create a call link — check your connection'); router.back(); });
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  /** true once the server has it */
  const patch = async (p: Partial<Link> & { revoke?: boolean }): Promise<boolean> => {
    if (!link) return false;
    const before = link;
    setLink({ ...link, ...p });
    try {
      await callControls.group?.request(`/calls/links/${link.code}`, { method: 'PATCH', body: p });
      return true;
    } catch {
      setLink(before);
      toast(p.revoke ? 'Couldn’t delete the link — check your connection' : 'Couldn’t update the link');
      return false;
    }
  };

  if (!link) {
    return (
      <Screen>
        <Header title="New call link" />
        <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center' }}><ActivityIndicator color={colors.accentText} /></View>
      </Screen>
    );
  }
  const url = callLinkUrl(link.code);

  return (
    <Screen>
      <Header title="New call link" />
      <View style={{ alignItems: 'center', paddingTop: 24, paddingHorizontal: 24, gap: 14 }}>
        <View style={{ width: 84, height: 84, borderRadius: 42, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}>
          <LinkIcon size={38} color={colors.accentText} style={{ transform: [{ rotate: '-45deg' }] }} />
        </View>
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 16 }} selectable>{url}</AppText>
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center' }}>
          Anyone with PingUp who has this link can join your call. Only share it with people you trust.
        </AppText>
      </View>
      <View style={{ marginTop: 18 }}>
        <Row icon={link.media === 'video' ? Video : Phone} label="Call type" sub={link.media === 'video' ? 'Video' : 'Voice'} onPress={() => { setPending(link.media); setTypeOpen(true); }} />
        <Row icon={ShieldCheck} label="Require approval to join call" sub="You let each person in" right={<Toggle value={link.requireApproval} onChange={(v) => void patch({ requireApproval: v })} label="Require approval to join call" />} />
        <Row icon={Share2} label="Share link" onPress={() => void Share.share({ message: callInviteText(link.media, link.code) }).catch(() => {})} />
        <Row icon={Copy} label="Copy link" onPress={() => void Clipboard.setStringAsync(url).then(() => toast('Link copied'))} />
        <Row icon={Trash2} label="Delete link" danger onPress={() => setConfirmDelete(true)} />
      </View>
      <View style={{ flex: 1 }} />
      <View style={{ paddingHorizontal: 20, paddingBottom: 12 }}>
        <Button title="Join call" onPress={() => void groupCall.joinLink(link.code).then((ok) => { if (ok) router.replace('/call/group'); })} />
      </View>
      <BottomInset />

      <BottomSheet visible={typeOpen} onClose={() => setTypeOpen(false)} title="Select a call type">
        <Radio label="Video" on={pending === 'video'} onPress={() => setPending('video')} />
        <Radio label="Voice" on={pending === 'voice'} onPress={() => setPending('voice')} />
        <View style={{ paddingHorizontal: 20, paddingTop: 8, paddingBottom: 12 }}>
          <Button title="OK" onPress={() => { setTypeOpen(false); if (pending !== link.media) void patch({ media: pending }); }} />
        </View>
      </BottomSheet>
      <ConfirmDialog
        visible={confirmDelete}
        title="Delete call link?"
        message="Anyone with this link won’t be able to join with it any more."
        confirmLabel="Delete"
        onConfirm={() => { setConfirmDelete(false); void patch({ revoke: true }).then((ok) => { if (ok) { toast('Call link deleted'); router.back(); } }); }}
        onCancel={() => setConfirmDelete(false)}
      />
    </Screen>
  );
}
