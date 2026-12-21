import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { AtSign, ChevronRight, Info, Mail, Phone, User, type LucideIcon } from 'lucide-react-native';
import { prettyE164 } from '@/lib/phone';
import { useMyAccount } from '@/lib/myAccount';
import { nav } from '@/lib/nav';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { ProfilePhoto } from './ProfilePhoto';
import { BottomInset } from './Screen';

function InfoRow({ icon: Icon, label, value, placeholder, note, onPress }: { icon: LucideIcon; label: string; value?: string | null; placeholder: string; note?: string; onPress?: () => void }) {
  const body = (
    <>
      <Icon size={22} color={colors.textSecondary} style={{ marginTop: 2 }} />
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontSize: 16.5, fontFamily: fonts.medium }}>{label}</AppText>
        <AppText style={{ fontSize: 15, marginTop: 3 }} color={value ? colors.textSecondary : colors.accentText} numberOfLines={3}>{value || placeholder}</AppText>
        {note ? <AppText variant="caption" color={colors.danger} style={{ marginTop: 3 }}>{note}</AppText> : null}
      </View>
      {onPress ? <ChevronRight size={18} color={colors.textTertiary} style={{ alignSelf: 'center' }} /> : null}
    </>
  );
  const row = { flexDirection: 'row' as const, gap: 24, paddingHorizontal: 24, paddingVertical: 16 };
  if (!onPress) return <View style={row} accessible accessibilityLabel={`${label}: ${value || 'not set'}`}>{body}</View>;
  return (
    <Pressable onPress={onPress} accessibilityRole="button" accessibilityLabel={`${label}: ${value || 'not set'}. Edit`}
      style={({ pressed }) => [row, { backgroundColor: pressed ? colors.raised : 'transparent' }]}>
      {body}
    </Pressable>
  );
}

/**
 * Photo + Name / About / Username / Phone / Email. Profile shows them; Edit profile details
 * (`editable`) opens a page per field. The photo can be changed from both.
 */
export function ProfileDetails({ editable }: { editable?: boolean }) {
  const { state } = useApp();
  const acc = useMyAccount();
  const field = (f: string) => () => nav.push({ pathname: '/edit-field', params: { field: f } });
  const loading = acc ? undefined : 'Loading…';
  return (
    <ScrollView contentContainerStyle={{ paddingTop: 28 }}>
      <ProfilePhoto size={150} />
      <View style={{ marginTop: 28 }}>
        <InfoRow icon={User} label="Name" value={state.profile.name} placeholder="Add your name" onPress={editable ? field('name') : undefined} />
        <InfoRow icon={Info} label="About" value={state.profile.about} placeholder="Add an About" onPress={editable ? () => nav.push('/about') : undefined} />
        <InfoRow icon={AtSign} label="Username" value={acc ? `@${acc.username}` : loading} placeholder="Add a username" onPress={editable ? field('username') : undefined} />
        <InfoRow icon={Phone} label="Phone" value={acc ? (acc.mobile ? prettyE164(acc.mobile) : null) : loading} placeholder="Add your phone number" onPress={editable ? field('mobile') : undefined} />
        <InfoRow icon={Mail} label="Email" value={acc ? acc.email : loading} placeholder="Add your email"
          note={acc?.email && !acc.emailVerified ? 'Not verified' : undefined} onPress={editable ? field('email') : undefined} />
      </View>
      {!editable ? (
        <AppText variant="caption" color={colors.textTertiary} style={{ paddingHorizontal: 24, marginTop: 8, lineHeight: 18 }}>
          Your photo, name and About are visible to people you chat with. Tap ✎ to change your details.
        </AppText>
      ) : null}
      <BottomInset extra={16} />
    </ScrollView>
  );
}
