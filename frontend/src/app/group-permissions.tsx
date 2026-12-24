import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Hourglass, Link2, MessageSquareText, Pencil, UserCheck, UserPlus, type LucideIcon } from 'lucide-react-native';
import { ChoiceDialog } from '@/components/Sheets';
import { SLOW_MODE_CHOICES, slowModeLabel } from '@/lib/messageExtras';
import { useApp } from '@/store/AppStore';
import { AppText } from '@/components/AppText';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { PERMS, permSection, permText, permValue, type PermKey } from '@/lib/groupDraft';
import { useGroupPerms } from '@/lib/useGroupPerms';
import { nav } from '@/lib/nav';
import { colors } from '@/theme';
import { t } from '@/i18n';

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
  const { state, groupAction, toast } = useApp();
  const slow = state.chats.find((c) => c.id === chatId)?.slowModeSeconds ?? 0;
  const [slowAsk, setSlowAsk] = useState(false);
  const setSlow = async (seconds: number) => {
    setSlowAsk(false);
    if (seconds === slow) return;
    await groupAction((l) => l.updateGroup(chatId, { slowModeSeconds: seconds }), t('groups.couldntSlow'));
  };
  return (
    <Screen>
      <Header title={t('groups.permissions')} />
      <ScrollView>
        {!canEdit ? (
          <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 14, lineHeight: 18 }}>
            {t('groups.onlyAdminsSettings')}
          </AppText>
        ) : null}
        {sections.map((s) => (
          <View key={s}>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 22, paddingBottom: 6, fontSize: 14 }}>{permSection(s)}</AppText>
            {PERMS.filter((x) => x.section === s).map((def) => {
              const Icon = ICONS[def.key];
              return (
                <Pressable
                  key={def.key}
                  onPress={() => nav.push({ pathname: '/group-permission', params: { key: def.key, ...(draft ? { draft: '1' } : { id: chatId }) } })}
                  accessibilityRole="button"
                  accessibilityLabel={`${permText(def).title}, ${permValue(def, perms[def.key])}`}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 22, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}
                >
                  <Icon size={22} color={colors.textSecondary} />
                  <View style={{ flex: 1 }}>
                    <AppText style={{ fontSize: 16 }}>{permText(def).title}</AppText>
                    <AppText variant="caption" color={colors.textSecondary}>{permValue(def, perms[def.key])}</AppText>
                  </View>
                </Pressable>
              );
            })}
            {s === 'Messaging' && !draft ? (
              // members wait this long between messages; admins don't (the server enforces it)
              <Pressable
                onPress={() => (canEdit ? setSlowAsk(true) : toast(t('groups.onlyAdminsThis')))}
                accessibilityRole="button"
                accessibilityLabel={t('groups.slowModeA11y', { value: slowModeLabel(slow) })}
                style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 22, paddingHorizontal: 22, paddingVertical: 12, backgroundColor: pressed ? colors.raised : 'transparent' })}
              >
                <Hourglass size={22} color={colors.textSecondary} />
                <View style={{ flex: 1 }}>
                  <AppText style={{ fontSize: 16 }}>{t('groups.slowMode')}</AppText>
                  <AppText variant="caption" color={colors.textSecondary}>{slow ? t('groups.slowEvery', { time: slowModeLabel(slow).replace(/^1 /, '') }) : t('common.off')}</AppText>
                </View>
              </Pressable>
            ) : null}
          </View>
        ))}
        <BottomInset extra={24} />
      </ScrollView>
      <ChoiceDialog
        visible={slowAsk}
        title={t('groups.slowMode')}
        message={t('groups.slowMsg')}
        choices={SLOW_MODE_CHOICES.map((c) => ({ label: c.seconds === slow ? `${c.label} ✓` : c.label, onPress: () => void setSlow(c.seconds) }))}
        onCancel={() => setSlowAsk(false)}
      />

    </Screen>
  );
}
