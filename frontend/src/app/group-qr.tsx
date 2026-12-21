import React, { useState } from 'react';
import { Pressable, ScrollView, Share, View, useWindowDimensions } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import * as Clipboard from 'expo-clipboard';
import { Copy, EllipsisVertical, RotateCcw, Share2 } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Avatar } from '@/components/Avatar';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { Logo } from '@/components/Logo';
import { QrCode } from '@/components/QrCode';
import { BottomInset, Screen } from '@/components/Screen';
import { ConfirmDialog, PopupMenu } from '@/components/Sheets';
import { groupCode, inviteCodeOf } from '@/lib/profileLink';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/**
 * Group QR code: people scan it in PingUp (Chats › QR › Scan code) to join — or ask to join when
 * the group requires admin approval. Admins can reset it, which stops the old code from working.
 */
export default function GroupQr() {
  const id = safeId(useLocalSearchParams<{ id?: string }>().id ?? '') ?? '';
  const { state, toast, groupAction } = useApp();
  const { width } = useWindowDimensions();
  const [menu, setMenu] = useState(false);
  const [confirmReset, setConfirmReset] = useState(false);
  const chat = state.chats.find((c) => c.id === id);
  const code = inviteCodeOf(chat?.inviteLink);
  const iAmAdmin = !!chat?.adminIds?.includes('me') && !chat?.left;
  const size = Math.min(250, width - 150);

  if (!chat || !code) {
    return (
      <Screen>
        <Header title="Group QR code" />
        <AppText color={colors.textSecondary} style={{ padding: 32, textAlign: 'center' }}>Only admins can share this group’s invite.</AppText>
      </Screen>
    );
  }
  const link = groupCode(code);
  const share = () =>
    void Share.share({ message: `Join my PingUp group “${chat.title}”. Open PingUp › QR code › Scan code, or tap: ${link}` }).catch(() => {});
  const copy = async () => {
    await Clipboard.setStringAsync(link);
    toast('Invite copied');
  };
  const reset = async () => {
    setConfirmReset(false);
    if ((await groupAction((l) => l.resetGroupInvite(chat.id), 'Couldn’t reset the QR code')) !== null) toast('QR code reset — the old one no longer works');
  };

  return (
    <Screen>
      <Header title="Group QR code" right={iAmAdmin ? <IconButton icon={EllipsisVertical} label="More options" onPress={() => setMenu(true)} /> : undefined} />
      <ScrollView contentContainerStyle={{ paddingTop: 64, paddingBottom: 24 }}>
        <View style={{ marginHorizontal: 40, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', paddingTop: 52, paddingBottom: 26, paddingHorizontal: 16 }}>
          <View style={{ position: 'absolute', top: -44, borderRadius: 48, borderWidth: 4, borderColor: colors.bg }}>
            <Avatar id={chat.avatarId} size={88} />
          </View>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 21, textAlign: 'center' }} numberOfLines={2}>{chat.title}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 2 }}>PingUp group</AppText>
          <View style={{ marginTop: 16, padding: 14, borderRadius: 18, backgroundColor: '#FFFFFF' }}>
            <QrCode value={link} size={size} center={<Logo size={Math.round(size * 0.17)} />} label="Group QR code" />
          </View>
        </View>
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginHorizontal: 32, marginTop: 20, fontSize: 14, lineHeight: 20 }}>
          {chat.approvalRequired
            ? 'Anyone with PingUp can scan this code to ask to join this group. An admin must approve them.'
            : 'Anyone with PingUp can scan this code to join this group. Only share it with people you trust.'}
        </AppText>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 36, marginTop: 24 }}>
          <Round label="Share" onPress={share}><Share2 size={22} color={colors.accentText} /></Round>
          <Round label="Copy" onPress={() => void copy()}><Copy size={22} color={colors.accentText} /></Round>
          {iAmAdmin ? <Round label="Reset" onPress={() => setConfirmReset(true)}><RotateCcw size={22} color={colors.accentText} /></Round> : null}
        </View>
        <BottomInset />
      </ScrollView>
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[{ label: 'Reset QR code', icon: RotateCcw, onPress: () => setConfirmReset(true) }]} />
      <ConfirmDialog
        visible={confirmReset}
        title="Reset QR code?"
        message="If you reset this group’s QR code, the current code and invite will stop working."
        confirmLabel="Reset"
        onCancel={() => setConfirmReset(false)}
        onConfirm={() => void reset()}
      />
    </Screen>
  );
}

function Round({ label, onPress, children }: { label: string; onPress: () => void; children: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={label} style={{ alignItems: 'center', gap: 8 }}>
      <View style={{ width: 56, height: 56, borderRadius: 28, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>{children}</View>
      <AppText variant="caption">{label}</AppText>
    </Pressable>
  );
}
