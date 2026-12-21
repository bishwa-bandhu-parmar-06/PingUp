import React from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Link2, MessageSquareText, Pencil, UserCheck, UserPlus, type LucideIcon } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { PERMS, permValue, type PermKey } from '@/lib/groupDraft';
import { useGroupPerms } from '@/lib/useGroupPerms';
import { nav } from '@/lib/nav';
import { colors } from '@/theme';

const ICONS: Record<PermKey, LucideIcon> = {
  adminOnlyAdd: UserPlus,
  adminOnlyInvite: Link2,
  approvalRequired: UserCheck,
  adminOnlyMessages: MessageSquareText,
  adminOnlyEdit: Pencil,
};

/** WhatsApp "Group permissions": Joining the group / Messaging / Managing the group. */
export default function GroupPermissions() {
  const { perms, draft, chatId, canEdit } = useGroupPerms();
  const sections = [...new Set(PERMS.map((x) => x.section))];
  return (
    <Screen>
      <Header title="Group permissions" />
      <ScrollView>
        {!canEdit ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 14, lineHeight: 18 }}>
            Only group admins can change these settings.
          </AppText>
        ) : null}
        {sections.map((s) => (
          <View key={s}>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 22, paddingBottom: 6, fontSize: 14 }}>{s}</AppText>
            {PERMS.filter((x) => x.section === s).map((def) => {
              const Icon = ICONS[def.key];
              return (
                <Pressable
                  key={def.key}
                  onPress={() => nav.push({ pathname: '/group-permission', params: { key: def.key, ...(draft ? { draft: '1' } : { id: chatId }) } })}
                  accessibilityRole="button"
                  accessibilityLabel={`${def.title}, ${permValue(def, perms[def.key])}`}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 22, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}
                >
                  <Icon size={22} color={colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <AppText style={{ fontSize: 16 }}>{def.title}</AppText>
                    <AppText variant="caption" color={colors.textSecondary}>{permValue(def, perms[def.key])}</AppText>
                  </View>
                </Pressable>
              );
            })}
          </View>
        ))}
        <BottomInset extra={24} />
      </ScrollView>
    </Screen>
  );
}
