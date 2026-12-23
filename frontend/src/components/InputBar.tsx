import React, { useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { Ban, Camera, Keyboard as KeyboardIcon, Mic, Paperclip, Pencil, Reply, SendHorizontal, Smile, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { nowMs } from '@/lib/time';
import { LIMITS } from '@/lib/validation';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { PopOnChange, PressableScale } from './Motion';
import { EMOJI, EMOJI_GROUPS } from '@/lib/emoji';
import { stickerSuggestionsFor, useChatSettings } from '@/lib/chatSettings';
import { useFontScale } from '@/lib/fontScale';

export { EMOJI };

export interface InputBarProps {
  value: string;
  onChangeText: (t: string) => void;
  onSend: () => void;
  onAttach: () => void;
  onCamera?: () => void;
  onMic?: () => void;
  attachOpen?: boolean;
  replyTo?: Message | null;
  editing?: Message | null;
  onCancelContext?: () => void;
  bottomInset: number;
  /** When set, the composer is replaced by an "unblock" bar */
  blockedName?: string;
  onUnblock?: () => void;
  /** sticker suggestions: send this emoji now, as a big "sticker" */
  onQuickSend?: (text: string) => void;
  /** Hold-to-record (WhatsApp): hold the mic to record, release to send, slide left to cancel, slide up to lock
   *  (keeps recording hands-free). A plain tap still starts / sends (onMic). */
  onMicHoldStart?: () => void;
  onMicHoldEnd?: (action: 'send' | 'cancel' | 'lock') => void;
  /** while the mic is held: the finger's slide so far (for the "slide to cancel" hint) */
  onMicHoldMove?: (dx: number, dy: number) => void;
}

/** how far (px) to slide the held mic left to cancel / up to lock */
export const MIC_CANCEL_PX = 90;
export const MIC_LOCK_PX = 80;
/** released at (dx, dy) from where the mic was pressed → what happens to the held recording */
export const micHoldAction = (dx: number, dy: number): 'send' | 'cancel' | 'lock' =>
  dx <= -MIC_CANCEL_PX ? 'cancel' : dy <= -MIC_LOCK_PX ? 'lock' : 'send';

/** Emoji · text · attach · camera, with the round mic button morphing into Send once there's text. Settings ›
 *  Chats: Enter is send (the return key sends), sticker suggestions (typing one emoji offers big versions to send). */
export function InputBar({ value, onChangeText, onSend, onAttach, onCamera, onMic, attachOpen, replyTo, editing, onCancelContext, bottomInset, blockedName, onUnblock, onQuickSend, onMicHoldStart, onMicHoldEnd, onMicHoldMove }: InputBarProps) {
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiGroup, setEmojiGroup] = useState(EMOJI_GROUPS[0].key);
  // hardware Back closes the emoji panel first (like WhatsApp), instead of leaving the chat
  useEffect(() => {
    if (!emojiOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setEmojiOpen(false); return true; });
    return () => sub.remove();
  }, [emojiOpen]);
  /** the cursor / selection in the box: emoji go in there, not at the end */
  const cursor = useRef<{ start: number; end: number } | null>(null);
  const settings = useChatSettings();
  const k = useFontScale();
  const stickers = settings.stickerSuggestions && !editing && onQuickSend ? stickerSuggestionsFor(value) : [];
  const input = useRef<TextInputInstance>(null);
  /** hold-to-record: where the finger went down, and whether this press became a hold */
  const hold = useRef<{ x: number; y: number; on: boolean }>({ x: 0, y: 0, on: false });
  const hasText = value.trim().length > 0;
  const ctx = editing ?? replyTo;
  const remaining = LIMITS.message.max - value.length;
  // ignore repeat taps within 400 ms (double-tap / rapid-fire guard; the store also rate-limits)
  const lastSend = useRef(0);
  const guardedSend = () => {
    const t = nowMs();
    if (t - lastSend.current < 400) return;
    lastSend.current = t;
    onSend();
  };

  if (blockedName) {
    return (
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: bottomInset + 12, backgroundColor: colors.bg, alignItems: 'center', gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ban size={14} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>You blocked {blockedName}</AppText>
        </View>
        <Pressable onPress={onUnblock} hitSlop={8} accessibilityRole="button" style={{ paddingVertical: 6 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>Tap to unblock</AppText>
        </Pressable>
      </View>
    );
  }

  const toggleEmoji = () => {
    if (emojiOpen) {
      setEmojiOpen(false);
      input.current?.focus();
    } else {
      Keyboard.dismiss();
      setEmojiOpen(true);
    }
  };
  const insertEmoji = (e: string) => {
    const at = cursor.current ?? { start: value.length, end: value.length };
    const start = Math.min(at.start, value.length);
    const end = Math.min(Math.max(at.end, start), value.length);
    const next = value.slice(0, start) + e + value.slice(end);
    if (next.length > LIMITS.message.max) return;
    cursor.current = { start: start + e.length, end: start + e.length };
    onChangeText(next);
  };
  const emojiList = EMOJI_GROUPS.find((g) => g.key === emojiGroup)?.list ?? EMOJI;

  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 8, paddingBottom: (emojiOpen ? 0 : bottomInset) + 8, backgroundColor: colors.bg }}>
      {ctx ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 4, marginBottom: 6, padding: 10, borderRadius: 14, backgroundColor: colors.surface, borderLeftWidth: 3, borderLeftColor: colors.accentText }}>
          {editing ? <Pencil size={16} color={colors.accentText} /> : <Reply size={16} color={colors.accentText} />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText} numberOfLines={1}>
              {editing ? 'Edit message' : `Replying to ${ctx.senderId === 'me' ? 'yourself' : getPerson(ctx.senderId).name}`}
            </AppText>
            <AppText numberOfLines={1} variant="caption" color={colors.textSecondary}>
              {ctx.text ?? ctx.caption ?? (ctx.kind === 'voice' ? 'Voice message' : ctx.kind === 'image' ? 'Photo' : ctx.kind === 'video' ? 'Video' : ctx.kind === 'poll' ? 'Poll' : 'Message')}
            </AppText>
          </View>
          <IconButton icon={X} label="Cancel" size={18} box={32} color={colors.textSecondary} onPress={onCancelContext} />
        </View>
      ) : null}
      {stickers.length ? (
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 4, paddingBottom: 6 }}>
          {stickers.map((e) => (
            <Pressable key={e} onPress={() => onQuickSend?.(e)} accessibilityRole="button" accessibilityLabel={`Send ${e} sticker`}
              style={({ pressed }) => ({ width: 64, height: 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
              <AppText style={{ fontSize: 40, lineHeight: 48 }}>{e}</AppText>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {remaining < 200 ? (
        <AppText variant="caption" color={remaining < 50 ? colors.danger : colors.textSecondary} style={{ textAlign: 'right', marginRight: 70, marginBottom: 4 }}>
          {remaining} characters left
        </AppText>
      ) : null}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        <View style={{ flex: 1, minHeight: 50, flexDirection: 'row', alignItems: 'flex-end', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 26, paddingHorizontal: 4, paddingVertical: 3 }}>
          <IconButton icon={emojiOpen ? KeyboardIcon : Smile} label={emojiOpen ? 'Show keyboard' : 'Emoji'} color={emojiOpen ? colors.accentText : colors.textSecondary} onPress={toggleEmoji} />
          <TextInput
            ref={input}
            value={value}
            onChangeText={onChangeText}
            onSelectionChange={(e) => { cursor.current = e.nativeEvent.selection; }}
            onFocus={() => { setEmojiOpen(false); }}
            placeholder="Message"
            placeholderTextColor={colors.textSecondary}
            selectionColor={colors.accentText}
            multiline
            // Settings › Chats › Enter is send: the return key sends instead of starting a new line
            submitBehavior={settings.enterIsSend ? 'submit' : 'newline'}
            returnKeyType={settings.enterIsSend ? 'send' : 'default'}
            onSubmitEditing={settings.enterIsSend ? () => { if (hasText) guardedSend(); } : undefined}
            maxLength={LIMITS.message.max}
            accessibilityLabel="Message"
            style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15.5 * k, maxHeight: 120 * k, minHeight: 42, paddingTop: 11, paddingBottom: 10, paddingHorizontal: 2, textAlignVertical: 'center' }}
          />
          <IconButton icon={attachOpen ? X : Paperclip} label="Attach" color={attachOpen ? colors.accentText : colors.textSecondary} onPress={onAttach} />
          {!hasText ? <IconButton icon={Camera} label="Camera" color={colors.textSecondary} onPress={onCamera} /> : null}
        </View>
        <PressableScale
          onPress={hasText ? guardedSend : onMic}
          onPressIn={(e) => { hold.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, on: false }; }}
          onLongPress={hasText || !onMicHoldStart ? undefined : () => { hold.current.on = true; onMicHoldStart(); }}
          delayLongPress={300}
          // the press must survive the slide (left to cancel / up to lock) until the finger lifts
          pressRetentionOffset={{ top: 400, left: 400, right: 400, bottom: 400 }}
          onTouchMove={(e) => { if (hold.current.on) onMicHoldMove?.(e.nativeEvent.pageX - hold.current.x, e.nativeEvent.pageY - hold.current.y); }}
          onPressOut={(e) => {
            if (!hold.current.on) return;
            hold.current.on = false;
            onMicHoldEnd?.(micHoldAction(e.nativeEvent.pageX - hold.current.x, e.nativeEvent.pageY - hold.current.y));
          }}
          scaleTo={0.88}
          accessibilityRole="button"
          accessibilityLabel={hasText ? (editing ? 'Save edit' : 'Send message') : 'Record voice message'}
          accessibilityHint={hasText ? undefined : 'Tap to start and tap again to send, or hold to record and release to send'}
          style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}
        >
          <PopOnChange trigger={hasText} peak={1.2}>
            {hasText ? <SendHorizontal size={22} color={colors.white} /> : <Mic size={22} color={colors.white} />}
          </PopOnChange>
        </PressableScale>
      </View>
      {emojiOpen ? (
        <View style={{ paddingTop: 8, paddingBottom: bottomInset + 6 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={{ paddingHorizontal: 4 }}
            style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            {EMOJI_GROUPS.map((g) => (
              <Pressable key={g.key} onPress={() => setEmojiGroup(g.key)} accessibilityRole="tab" accessibilityLabel={g.label} accessibilityState={{ selected: g.key === emojiGroup }}
                style={{ paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 2, borderBottomColor: g.key === emojiGroup ? colors.accentText : 'transparent' }}>
                <AppText style={{ fontSize: 20, lineHeight: 26, opacity: g.key === emojiGroup ? 1 : 0.55 }}>{g.icon}</AppText>
              </Pressable>
            ))}
          </ScrollView>
          <ScrollView style={{ height: 240 }} keyboardShouldPersistTaps="always" nestedScrollEnabled contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', paddingTop: 4 }}>
            {emojiList.map((e) => (
              <Pressable key={e} onPress={() => insertEmoji(e)} accessibilityLabel={`Insert ${e}`} style={({ pressed }) => ({ width: '12.5%', height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
                <AppText style={{ fontSize: 26, lineHeight: 32 }}>{e}</AppText>
              </Pressable>
            ))}
          </ScrollView>
        </View>
      ) : null}
    </View>
  );
}
