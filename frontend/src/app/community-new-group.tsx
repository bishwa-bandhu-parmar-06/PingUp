import React, { useState } from 'react';
import { KeyboardAvoidingView, ScrollView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AppText } from '@/components/AppText';
import { useCommunityRun } from '@/components/CommunityBits';
import { Button, Field, Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { communities, useCommunity } from '@/lib/communityStore';
import { nav } from '@/lib/nav';
import { LIMITS, safeId, sanitizeGroupName, sanitizeText } from '@/lib/validation';
import { colors, fonts } from '@/theme';
import { t } from '@/i18n';

/** A new group inside the community: it starts with just me, members join from the community screen. */
export default function CommunityNewGroup() {
  const id = safeId(useLocalSearchParams<{ id?: string }>().id ?? '') ?? '';
  const info = useCommunity(id);
  const run = useCommunityRun();
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [approval, setApproval] = useState(false);
  const [busy, setBusy] = useState(false);
  const clean = sanitizeGroupName(title);

  const create = async () => {
    if (busy || !clean) return;
    setBusy(true);
    const chatId = await run(() => communities.newGroup(id, {
      title: clean, description: sanitizeText(description, LIMITS.groupDescription.max, { multiline: true }) || undefined, approvalRequired: approval,
    }));
    setBusy(false);
    if (chatId) nav.replace({ pathname: '/chat/[id]', params: { id: chatId } });
  };

  return (
    <Screen>
      <Header title={t('communities.createNewGroup')} subtitle={info ? info.name : undefined} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView contentContainerStyle={{ padding: 20, gap: 18 }} keyboardShouldPersistTaps="handled">
          <Field label={t('communities.groupName')} value={title} onChangeText={setTitle} maxLength={LIMITS.groupName.max * 2} autoFocus />
          <Field label={t('communities.descLabel')} value={description} onChangeText={setDescription} multiline maxLength={LIMITS.groupDescription.max} style={{ minHeight: 72 }} />
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            <View style={{ flex: 1 }}>
              <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }}>{t('communities.approvalTitle')}</AppText>
              <AppText variant="caption" color={colors.textSecondary}>{t('communities.approvalNote')}</AppText>
            </View>
            <Toggle value={approval} onChange={setApproval} label={t('communities.approvalTitle')} />
          </View>
          <Button title={busy ? t('communities.creating') : t('communities.createGroup')} onPress={() => void create()} disabled={busy || !clean} />
        </ScrollView>
      </KeyboardAvoidingView>
      <BottomInset />
    </Screen>
  );
}
