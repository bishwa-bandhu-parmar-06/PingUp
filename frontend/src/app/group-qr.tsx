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
import { withSystemUi } from '@/lib/appLock';
import { groupCode, inviteCodeOf } from '@/lib/profileLink';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** Group QR code: people scan it in PingUp (Chats › QR › Scan code) to join — or ask to join when the group
 *  requires admin approval. Admins can reset it, which stops the old code from working. */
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
        <Header title={t('groups.groupQr')} />
        <AppText color={colors.textSecondary} style={{ padding: 32, textAlign: 'center' }}>{t('groups.onlyAdminsShareDot')}</AppText>
      </Screen>
    );
  }
  const link = groupCode(code);
  const share = () =>
    void withSystemUi(() => Share.share({ message: t('misc.groupQrShare', { title: chat.title, link }) })).catch(() => {});
  const copy = async () => {
    await Clipboard.setStringAsync(link);
    toast(t('groups.inviteCopied'));
  };
  const reset = async () => {
    setConfirmReset(false);
    if ((await groupAction((l) => l.resetGroupInvite(chat.id), t('groups.couldntReset'))) !== null) toast(t('groups.qrResetDone'));
  };

  return (
    <Screen>
      <Header title={t('groups.groupQr')} right={iAmAdmin ? <IconButton icon={EllipsisVertical} label={t('common.moreOptions')} onPress={() => setMenu(true)} /> : undefined} />
      <ScrollView contentContainerStyle={{ paddingTop: 64, paddingBottom: 24 }}>
        <View style={{ marginHorizontal: 40, borderRadius: 20, backgroundColor: colors.surface, alignItems: 'center', paddingTop: 52, paddingBottom: 26, paddingHorizontal: 16 }}>
          <View style={{ position: 'absolute', top: -44, borderRadius: 48, borderWidth: 4, borderColor: colors.bg }}>
            <Avatar id={chat.avatarId} size={88} />
          </View>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 21, textAlign: 'center' }} numberOfLines={2}>{chat.title}</AppText>
          <AppText color={colors.textSecondary} style={{ marginTop: 2 }}>{t('groups.pingupGroup')}</AppText>
          <View style={{ marginTop: 16, padding: 14, borderRadius: 18, backgroundColor: '#FFFFFF' }}>
            <QrCode value={link} size={size} center={<Logo size={Math.round(size * 0.17)} />} label={t('groups.groupQr')} />
          </View>
        </View>
        <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', marginHorizontal: 32, marginTop: 20, fontSize: 14, lineHeight: 20 }}>
          {chat.approvalRequired
            ? t('groups.scanApproval')
            : t('groups.scanJoin')}
        </AppText>
        <View style={{ flexDirection: 'row', justifyContent: 'center', gap: 36, marginTop: 24 }}>
          <Round label={t('common.share')} onPress={share}><Share2 size={22} color={colors.accentText} /></Round>
          <Round label={t('common.copy')} onPress={() => void copy()}><Copy size={22} color={colors.accentText} /></Round>
          {iAmAdmin ? <Round label={t('groups.reset')} onPress={() => setConfirmReset(true)}><RotateCcw size={22} color={colors.accentText} /></Round> : null}
        </View>
        <BottomInset />
      </ScrollView>
      <PopupMenu visible={menu} onClose={() => setMenu(false)} items={[{ label: t('groups.resetQr'), icon: RotateCcw, onPress: () => setConfirmReset(true) }]} />
      <ConfirmDialog
        visible={confirmReset}
        title={t('groups.resetTitle')}
        message={t('groups.resetMsg')}
        confirmLabel={t('groups.reset')}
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
