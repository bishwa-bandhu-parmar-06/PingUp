import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AppText } from '@/components/AppText';
import { Toggle } from '@/components/Controls';
import { Radio } from '@/components/GroupBits';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { groupDraft, PERMS, type PermKey } from '@/lib/groupDraft';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';
import { useGroupPerms } from '@/lib/useGroupPerms';

/** One permission: "Who can …" Everyone / Only admins, or the Require admin approval switch. */
export default function GroupPermission() {
  const { key } = useLocalSearchParams<{ key?: string }>();
  const def = PERMS.find((p) => p.key === key);
  const { perms, draft, chatId, canEdit } = useGroupPerms();
  const { groupAction, toast } = useApp();
  // shows the new choice at once while the server confirms (the group then reloads with the real value)
  const [pending, setPending] = useState<boolean | null>(null);
  if (!def) return <Screen><Header title="Group permissions" /></Screen>;
  const value = pending ?? perms[def.key];

  const choose = async (on: boolean) => {
    if (on === value) return;
    if (!canEdit) return toast('Only group admins can change this');
    if (draft) return groupDraft.setPerm(def.key as PermKey, on);
    setPending(on);
    await groupAction((l) => l.updateGroup(chatId, { [def.key]: on }), 'Couldn’t change the setting');
    setPending(null);
  };

  return (
    <Screen>
      <Header title={def.title} />
      <ScrollView>
        {def.toggle ? (
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 24, paddingVertical: 18 }}>
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 16 }}>{def.title}</AppText>
              <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 2, lineHeight: 18 }}>
                {def.note} People who scan the group QR code or open its invite wait until an admin approves them in Group info.
              </AppText>
            </View>
            <Toggle value={value} onChange={(v) => void choose(v)} label={def.title} />
          </View>
        ) : (
          <>
            <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 20, paddingBottom: 8, fontSize: 14, fontFamily: fonts.medium }}>{def.who}</AppText>
            <Radio label="Everyone" on={!value} onPress={() => void choose(false)} disabled={!canEdit} />
            <Radio label="Only admins" on={value} onPress={() => void choose(true)} disabled={!canEdit} />
            {def.note ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 16, lineHeight: 19, fontSize: 14 }}>{def.note}</AppText> : null}
          </>
        )}
        {!canEdit ? <AppText variant="caption" color={colors.textSecondary} style={{ paddingHorizontal: 24, paddingTop: 12 }}>Only group admins can change this.</AppText> : null}
        <BottomInset />
      </ScrollView>
    </Screen>
  );
}
