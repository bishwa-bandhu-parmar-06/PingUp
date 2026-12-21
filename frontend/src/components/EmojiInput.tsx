import React, { useCallback, useId, useState } from 'react';
import { Keyboard, Pressable, ScrollView, TextInput, View, type TextInputProps } from 'react-native';
import { Keyboard as KeyboardIcon, Smile } from 'lucide-react-native';
import { EMOJI_GROUPS } from '@/lib/emoji';
import { colors } from '@/theme';
import { AppText } from './AppText';
import { Field, type FieldProps } from './Controls';

type Input = React.ComponentRef<typeof TextInput>;
/** each emoji-enabled box's input + last cursor position, by the hook's id (kept outside React state) */
const inputs = new Map<string, Input>();
const cursors = new Map<string, { start: number; end: number }>();

/** Code points, so 😀 counts as one (matches the server's limits). */
export const cpLength = (s: string) => Array.from(s).length;

/**
 * Adds a 😊 button to a text box: tap it and the keyboard makes way for an emoji panel (tap ⌨ or the
 * box to type again); emoji go in at the cursor and never past `max` characters.
 *
 *   const emoji = useEmojiInput(value, setValue, { max: 40 });
 *   <TextInput ref={emoji.ref} {...emoji.inputProps} value={value} onChangeText={setValue} />  {emoji.button}
 *   …{emoji.panel} below the box
 */
export function useEmojiInput(value: string, onChange: (next: string) => void, { max }: { max?: number } = {}) {
  const id = useId();
  const ref = useCallback((el: Input | null) => {
    if (el) inputs.set(id, el);
    else { inputs.delete(id); cursors.delete(id); }
  }, [id]);
  const [open, setOpen] = useState(false);
  const [group, setGroup] = useState(EMOJI_GROUPS[0].key);

  const insert = (e: string) => {
    const at = cursors.get(id) ?? { start: value.length, end: value.length };
    const start = Math.min(at.start, value.length);
    const end = Math.min(Math.max(at.end, start), value.length);
    const next = value.slice(0, start) + e + value.slice(end);
    if (max && cpLength(next) > max) return;
    cursors.set(id, { start: start + e.length, end: start + e.length });
    onChange(next);
  };
  const toggle = () => {
    if (open) {
      setOpen(false);
      inputs.get(id)?.focus();
    } else {
      Keyboard.dismiss();
      setOpen(true);
    }
  };

  const inputProps: Partial<TextInputProps> = {
    onSelectionChange: (e) => { cursors.set(id, e.nativeEvent.selection); },
    onPressIn: () => setOpen(false),
    onFocus: () => setOpen(false),
  };

  const button = (
    <Pressable onPress={toggle} hitSlop={10} accessibilityRole="button" accessibilityLabel={open ? 'Show keyboard' : 'Add emoji'} style={{ padding: 2 }}>
      {open ? <KeyboardIcon size={22} color={colors.accentText} /> : <Smile size={22} color={colors.textSecondary} />}
    </Pressable>
  );

  const list = EMOJI_GROUPS.find((g) => g.key === group)?.list ?? [];
  const panel = open ? (
    <View style={{ marginTop: 12, borderRadius: 16, borderWidth: 1, borderColor: colors.border, backgroundColor: colors.surface, overflow: 'hidden' }}>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled" contentContainerStyle={{ paddingHorizontal: 6, paddingVertical: 4 }}
        style={{ borderBottomWidth: 1, borderBottomColor: colors.border, flexGrow: 0 }}>
        {EMOJI_GROUPS.map((g) => (
          <Pressable key={g.key} onPress={() => setGroup(g.key)} accessibilityRole="tab" accessibilityLabel={g.label} accessibilityState={{ selected: g.key === group }}
            style={{ paddingHorizontal: 10, paddingVertical: 6, borderBottomWidth: 2, borderBottomColor: g.key === group ? colors.accentText : 'transparent' }}>
            <AppText style={{ fontSize: 20, lineHeight: 26, opacity: g.key === group ? 1 : 0.55 }}>{g.icon}</AppText>
          </Pressable>
        ))}
      </ScrollView>
      <ScrollView style={{ height: 230 }} keyboardShouldPersistTaps="handled" nestedScrollEnabled contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', padding: 4 }}>
        {list.map((e) => (
          <Pressable key={e} onPress={() => insert(e)} accessibilityRole="button" accessibilityLabel={`Insert ${e}`}
            style={({ pressed }) => ({ width: '12.5%', height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: 10, backgroundColor: pressed ? 'rgba(255,255,255,0.08)' : 'transparent' })}>
            <AppText style={{ fontSize: 26, lineHeight: 32 }}>{e}</AppText>
          </Pressable>
        ))}
      </ScrollView>
    </View>
  ) : null;

  return { ref, inputProps, button, panel, open, close: () => setOpen(false) };
}

/** A `Field` with the 😊 button and emoji panel built in — for names, About and the like. */
export function EmojiField({ value, onChangeText, max, hint, ...rest }: FieldProps & { value: string; onChangeText: (t: string) => void; max?: number }) {
  const { ref: emojiRef, inputProps: emojiProps, button: emojiButton, panel: emojiPanel, close: closeEmoji } = useEmojiInput(value, onChangeText, { max: max ?? rest.maxLength });
  return (
    <View>
      <Field
        {...rest}
        value={value}
        onChangeText={onChangeText}
        inputRef={emojiRef}
        onSelectionChange={emojiProps.onSelectionChange}
        onPressIn={emojiProps.onPressIn}
        onFocus={(e) => { closeEmoji(); rest.onFocus?.(e); }}
        right={emojiButton}
        hint={hint}
      />
      {emojiPanel}
    </View>
  );
}
