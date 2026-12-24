import React, { useState } from 'react';
import { KeyboardAvoidingView, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { useCommunityRun } from '@/components/CommunityBits';
import { Button, Field } from '@/components/Controls';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { communities, useCommunity } from '@/lib/communityStore';
import { nav } from '@/lib/nav';
import { LIMITS, safeId, sanitizeGroupName, sanitizeText } from '@/lib/validation';
import { t } from '@/i18n';

/** Community info › name or description (admins). */
export default function CommunityEdit() {
  const p = useLocalSearchParams<{ id?: string; field?: string }>();
  const id = safeId(p.id ?? '') ?? '';
  const field = p.field === 'description' ? 'description' : 'name';
  const info = useCommunity(id);
  const run = useCommunityRun();
  const initial = (field === 'name' ? info?.name : info?.description) ?? '';
  const [text, setText] = useState<string | null>(null);
  const value = text ?? initial;
  const [saving, setSaving] = useState(false);
  const clean = field === 'name' ? sanitizeGroupName(value) : sanitizeText(value, LIMITS.groupDescription.max, { multiline: true });
  const canSave = !saving && clean !== initial.trim() && (field !== 'name' || !!clean);

  const save = async () => {
    if (!canSave) return;
    setSaving(true);
    const ok = await run(() => communities.update(id, field === 'name' ? { name: clean } : { description: clean }));
    setSaving(false);
    if (ok !== null) nav.back();
  };

  return (
    <Screen>
      <Header title={field === 'name' ? t('communities.nameLabel') : t('communities.descLabel')} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <View style={{ padding: 20, gap: 18 }}>
          <Field
            value={value}
            onChangeText={setText}
            autoFocus
            multiline={field === 'description'}
            maxLength={field === 'name' ? LIMITS.groupName.max * 2 : LIMITS.groupDescription.max}
            placeholder={field === 'name' ? t('communities.namePlaceholder') : t('communities.descPlaceholder')}
          />
          <Button title={t('common.save')} onPress={() => void save()} disabled={!canSave} />
        </View>
      </KeyboardAvoidingView>
      <BottomInset />
    </Screen>
  );
}
