import React, { useState } from 'react';
import { KeyboardAvoidingView, Pressable, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { AppText } from '@/components/AppText';
import { useEmojiInput } from '@/components/EmojiInput';
import { Header } from '@/components/Header';
import { BottomInset, Screen } from '@/components/Screen';
import { nav } from '@/lib/nav';
import { LIMITS, safeId, sanitizeGroupName, sanitizeText } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { useDiscardGuard } from '@/components/UiDiscardGuard';
import { colors, fonts } from '@/theme';

const FIELDS = {
  name: { title: 'Group name', placeholder: 'Enter group name', max: LIMITS.groupName.max, multiline: false },
  description: { title: 'Group description', placeholder: 'Add group description', max: LIMITS.groupDescription.max, multiline: true },
  tag: { title: 'Member tag', placeholder: 'Add a tag, like “Mom” or “Team lead”', max: 30, multiline: false },
} as const;

/** WhatsApp single-field editor: the text box with a counter + emoji, Cancel | OK at the bottom. */
export default function GroupEdit() {
  const p = useLocalSearchParams<{ id?: string; field?: string }>();
  const id = safeId(p.id ?? '') ?? '';
  const field = (p.field && p.field in FIELDS ? p.field : 'name') as keyof typeof FIELDS;
  const f = FIELDS[field];
  const { state, groupAction, toast } = useApp();
  const chat = state.chats.find((c) => c.id === id);
  const initial = field === 'name' ? (chat?.named === false ? '' : chat?.title ?? '') : field === 'description' ? chat?.description ?? '' : chat?.memberTags?.me ?? '';
  const [text, setText] = useState(initial);
  const { ref: emojiRef, inputProps: emojiProps, button: emojiButton, panel: emojiPanel } = useEmojiInput(text, (t) => setText(f.multiline ? t : t.replace(/\n/g, ' ')), { max: f.max });
  const [saving, setSaving] = useState(false);
  const left = f.max - [...text].length;
  const clean = field === 'name' ? sanitizeGroupName(text) : sanitizeText(text, f.max, { multiline: f.multiline });
  const canSave = !saving && clean !== initial.trim() && (field !== 'name' || !!clean);
  // typed but not saved: leaving asks first
  const guard = useDiscardGuard(!saving && text !== initial);

  const save = async () => {
    if (!canSave || !chat) return;
    setSaving(true);
    const ok = await groupAction((l) => (field === 'tag' ? l.setMemberTag(chat.id, clean) : l.updateGroup(chat.id, field === 'name' ? { title: clean } : { description: clean })));
    setSaving(false);
    if (ok === null) return;
    if (field === 'tag') toast(clean ? 'Member tag saved' : 'Member tag removed');
    guard.leave(() => nav.back());
  };

  return (
    <Screen>
      <Header title={f.title} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <View style={{ flex: 1, padding: 20 }}>
          <View style={{ flexDirection: 'row', alignItems: f.multiline ? 'flex-start' : 'center', gap: 12 }}>
            <View style={{ flex: 1, minHeight: 56, borderRadius: 14, borderWidth: 2, borderColor: colors.accentText, paddingHorizontal: 16, paddingVertical: f.multiline ? 12 : 0, justifyContent: 'center' }}>
              <TextInput
                ref={emojiRef}
                {...emojiProps}
                value={text}
                onChangeText={(t) => setText(f.multiline ? t : t.replace(/\n/g, ' '))}
                placeholder={f.placeholder}
                placeholderTextColor={colors.textTertiary}
                maxLength={f.max}
                multiline={f.multiline}
                autoFocus
                onSubmitEditing={f.multiline ? undefined : () => void save()}
                style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 17, maxHeight: 200, textAlignVertical: f.multiline ? 'top' : 'center' }}
                accessibilityLabel={f.title}
              />
            </View>
            <AppText color={colors.textSecondary} style={{ minWidth: 30, textAlign: 'right' }}>{left}</AppText>
            {emojiButton}
          </View>
          {emojiPanel}
          {field === 'tag' ? (
            <AppText variant="caption" color={colors.textSecondary} style={{ marginTop: 14, lineHeight: 18 }}>
              Your tag shows next to your name for everyone in this group. Leave it empty to remove it.
            </AppText>
          ) : null}
        </View>
        <View style={{ flexDirection: 'row', borderTopWidth: 1, borderTopColor: colors.border }}>
          <Pressable onPress={() => nav.back()} style={{ flex: 1, alignItems: 'center', paddingVertical: 18, borderRightWidth: 1, borderRightColor: colors.border }} accessibilityRole="button">
            <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 16 }}>Cancel</AppText>
          </Pressable>
          <Pressable onPress={() => void save()} disabled={!canSave} style={{ flex: 1, alignItems: 'center', paddingVertical: 18 }} accessibilityRole="button" accessibilityState={{ disabled: !canSave }}>
            <AppText color={canSave ? colors.accentText : colors.textTertiary} style={{ fontFamily: fonts.semibold, fontSize: 16 }}>{saving ? 'Saving…' : 'OK'}</AppText>
          </Pressable>
        </View>
        <BottomInset />
      </KeyboardAvoidingView>
      {guard.dialog}
    </Screen>
  );
}
