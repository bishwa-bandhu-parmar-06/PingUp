import React, { useState } from 'react';
import { KeyboardAvoidingView, Pressable, ScrollView, TextInput, View } from 'react-native';
import { useLocalSearchParams } from 'expo-router';
import { SendHorizontal, X } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { Toggle } from '@/components/Controls';
import { Header } from '@/components/Header';
import { IconButton } from '@/components/IconButton';
import { BottomInset, Screen } from '@/components/Screen';
import { useDiscardGuard } from '@/components/UiDiscardGuard';
import { nav } from '@/lib/nav';
import { POLL_LIMITS } from '@/lib/polls';
import { safeId } from '@/lib/validation';
import { useApp } from '@/store/AppStore';
import { colors, fonts } from '@/theme';

/** Attach › Poll (WhatsApp's "Create poll"): a question, 2–12 options and "Allow multiple answers". A new empty
 *  option row appears once the last one has text. Sent end-to-end encrypted like any message. */
export default function CreatePoll() {
  const p = useLocalSearchParams<{ chatId?: string }>();
  const chatId = safeId(p.chatId ?? '') ?? '';
  const { state, sendPoll } = useApp();
  const chat = state.chats.find((c) => c.id === chatId);
  const [question, setQuestion] = useState('');
  const [options, setOptions] = useState<string[]>(['', '']);
  const [multi, setMulti] = useState(true);
  const filled = options.map((o) => o.trim()).filter(Boolean);
  const dupes = new Set(filled.map((o) => o.toLowerCase())).size !== filled.length;
  const canSend = !!chat && !!question.trim() && filled.length >= POLL_LIMITS.minOptions && !dupes;
  const guard = useDiscardGuard(!!question.trim() || filled.length > 0, { title: 'Discard poll?', message: 'Your question and options will be lost.' });

  const setOption = (i: number, text: string) => {
    setOptions((list) => {
      const next = list.map((o, j) => (j === i ? text.replace(/\n/g, ' ') : o));
      // always one empty row at the end to type the next option, up to 12
      if (next[next.length - 1].trim() && next.length < POLL_LIMITS.maxOptions) next.push('');
      return next;
    });
  };
  const removeOption = (i: number) => setOptions((list) => {
    const next = list.filter((_, j) => j !== i);
    while (next.length < POLL_LIMITS.minOptions) next.push('');
    return next;
  });

  const send = () => {
    if (!canSend || !chat) return;
    if (sendPoll(chat.id, question, options, multi)) guard.leave(() => nav.back());
  };

  return (
    <Screen>
      <Header title="Create poll" subtitle={chat?.title} />
      <KeyboardAvoidingView behavior="height" style={{ flex: 1 }}>
        <ScrollView keyboardShouldPersistTaps="handled" contentContainerStyle={{ padding: 20, paddingBottom: 96, gap: 8 }}>
          <AppText variant="caption" color={colors.textSecondary} style={{ fontFamily: fonts.semibold }}>Question</AppText>
          <TextInput
            value={question}
            onChangeText={(t) => setQuestion(t.replace(/\n/g, ' '))}
            placeholder="Ask question"
            placeholderTextColor={colors.textTertiary}
            maxLength={POLL_LIMITS.question}
            multiline
            autoFocus
            style={{ color: colors.text, fontFamily: fonts.regular, fontSize: 17, paddingVertical: 10, borderBottomWidth: 2, borderBottomColor: colors.accentText }}
            accessibilityLabel="Poll question"
          />
          <AppText variant="caption" color={colors.textSecondary} style={{ fontFamily: fonts.semibold, marginTop: 18 }}>Options</AppText>
          {options.map((o, i) => (
            <View key={i} style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
              <TextInput
                value={o}
                onChangeText={(t) => setOption(i, t)}
                placeholder="+ Add"
                placeholderTextColor={colors.textTertiary}
                maxLength={POLL_LIMITS.option}
                style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 16, paddingVertical: 10, borderBottomWidth: 1, borderBottomColor: colors.border }}
                accessibilityLabel={`Option ${i + 1}`}
              />
              {o && options.length > POLL_LIMITS.minOptions ? <IconButton icon={X} label={`Remove option ${i + 1}`} onPress={() => removeOption(i)} /> : null}
            </View>
          ))}
          {dupes ? <AppText variant="caption" color={colors.danger}>Each option must be different</AppText> : null}
          <AppText variant="caption" color={colors.textTertiary}>{`Up to ${POLL_LIMITS.maxOptions} options`}</AppText>
          <Pressable onPress={() => setMulti((v) => !v)} accessibilityRole="switch" accessibilityState={{ checked: multi }}
            style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 22, paddingVertical: 6 }}>
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 16 }}>Allow multiple answers</AppText>
              <AppText variant="caption" color={colors.textSecondary}>People can pick more than one option</AppText>
            </View>
            <Toggle value={multi} onChange={setMulti} label="Allow multiple answers" />
          </Pressable>
        </ScrollView>
        <View style={{ position: 'absolute', right: 20, bottom: 20 }}>
          <Pressable onPress={send} disabled={!canSend} accessibilityRole="button" accessibilityLabel="Send poll" accessibilityState={{ disabled: !canSend }}
            style={({ pressed }) => ({ width: 56, height: 56, borderRadius: 28, alignItems: 'center', justifyContent: 'center', backgroundColor: canSend ? colors.accent : colors.control, opacity: pressed ? 0.85 : 1 })}>
            <SendHorizontal size={22} color={colors.white} />
          </Pressable>
        </View>
        <BottomInset />
      </KeyboardAvoidingView>
      {guard.dialog}
    </Screen>
  );
}
