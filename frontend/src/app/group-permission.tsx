import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AppText } from '@/components/AppText';
import { Toggle } from '@/components/Controls';
import { Radio } from '@/components/GroupBits';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { groupDraft, PERMS, permText, type PermKey } from '@/lib/groupDraft';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { useGroupPerms } from '@/lib/useGroupPerms';
import { t } from '@/i18n';

/** One permission: "Who can …" Everyone / Only admins, or the Require admin approval switch. */
export default function GroupPermission() {
  const { key } = useLocalSearchParams<{ key?: string }>();
  const def = PERMS.find((p) => p.key === key);
  const { perms, draft, chatId, canEdit } = useGroupPerms();
  const { groupAction, toast } = useApp();
  // shows the new choice at once while the server confirms (the group then reloads with the real value)
  const [pending, setPending] = useState<boolean | null>(null);
  if (!def) return <Screen><Header title={t('groups.permissions')} /></Screen>;
  const value = pending ?? perms[def.key];
  const txt = permText(def);

  const choose = async (on: boolean) => {
    if (on === value) return;
    if (!canEdit) return toast(t('groups.onlyAdminsThis'));
    if (draft) return groupDraft.setPerm(def.key as PermKey, on);
    setPending(on);
    await groupAction((l) => l.updateGroup(chatId, { [def.key]: on }), t('groups.couldntChange'));
    setPending(null);
  };

  return (
    <Screen>
      <Header title={txt.title} />
      <ScrollView>
        {def.toggle ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 18 }}>
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 16 }}>{txt.title}</AppText>
              <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2, lineHeight: 18 }}>
                {txt.note} {t('groups.approvalWait')}
              </AppText>
            </View>
            <Toggle value={value} onChange={(v) => void choose(v)} label={txt.title} />
          </View>
        ) : (
          <>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 20, paddingBottom: 8, fontSize: 14, fontFamily: fonts.medium }}>{txt.who}</AppText>
            <Radio label={t('groups.everyone')} on={!value} onPress={() => void choose(false)} disabled={!canEdit} />
            <Radio label={t('groups.onlyAdmins')} on={value} onPress={() => void choose(true)} disabled={!canEdit} />
            {txt.note ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 16, lineHeight: 19, fontSize: 14 }}>{txt.note}</AppText> : null}
          </>
        )}
        {!canEdit ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12 }}>{t('groups.onlyAdminsThisDot')}</AppText> : null}
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
