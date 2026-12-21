import React, { useRef, useState } from 'react';
import { Image, Keyboard, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { Ban, Camera, Keyboard as KeyboardIcon, Mic, Paperclip, Pencil, Play, Reply, SendHorizontal, Smile, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { nowMs } from '@/lib/time';
import { LIMITS } from '@/lib/validation';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { IconButton } from './IconButton';
import { PopOnChange, PressableScale } from './Motion';
import { EMOJI } from '@/lib/emoji';
import { stickerSuggestionsFor, useChatSettings } from '@/lib/chatSettings';
import { useFontScale } from '@/lib/fontScale';
import { recentMedia, type RecentAsset } from '@/lib/gallery';

/** recent photos the user closed or already sent: not offered again (this session) */
const dismissedRecent = new Set<string>();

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
  /** recent media suggestions: open the preview for a photo / video taken a moment ago */
  onPickRecent?: (a: RecentAsset) => void;
}

/**
 * Emoji · text · attach · camera, with the round mic button morphing into Send once there's text.
 * Settings › Chats: Enter is send (the return key sends), sticker suggestions (typing one emoji offers
 * big versions to send), recent media suggestions (a photo you just took is offered above the box).
 */
export function InputBar({ value, onChangeText, onSend, onAttach, onCamera, onMic, attachOpen, replyTo, editing, onCancelContext, bottomInset, blockedName, onUnblock, onQuickSend, onPickRecent }: InputBarProps) {
  const [emojiOpen, setEmojiOpen] = useState(false);
  const settings = useChatSettings();
  const k = useFontScale();
  const [recent, setRecent] = useState<RecentAsset[]>([]);
  const stickers = settings.stickerSuggestions && !editing && onQuickSend ? stickerSuggestionsFor(value) : [];
  const showRecent = settings.recentMediaSuggestions && !!onPickRecent && !value && !editing && recent.length > 0;
  const lookForRecent = () => {
    if (!settings.recentMediaSuggestions || !onPickRecent) return;
    void recentMedia(dismissedRecent).then(setRecent);
  };
  const closeRecent = () => {
    for (const a of recent) dismissedRecent.add(a.id);
    setRecent([]);
  };
  const input = useRef<TextInputInstance>(null);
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
    if (value.length + e.length <= LIMITS.message.max) onChangeText(value + e);
  };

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
      {showRecent ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, marginHorizontal: 4, marginBottom: 6 }}>
          <AppText variant="caption" color={colors.textSecondary}>Recent</AppText>
          <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6 }} style={{ flex: 1 }}>
            {recent.map((a) => (
              <Pressable key={a.id} onPress={() => { dismissedRecent.add(a.id); setRecent((r) => r.filter((x) => x.id !== a.id)); onPickRecent?.(a); }}
                accessibilityRole="button" accessibilityLabel={a.video ? 'Send this recent video' : 'Send this recent photo'}
                style={{ width: 56, height: 56, borderRadius: 12, overflow: 'hidden', backgroundColor: colors.raised }}>
                <Image source={{ uri: a.uri }} style={{ width: 56, height: 56 }} resizeMode="cover" />
                {a.video ? <View style={{ position: 'absolute', right: 4, bottom: 4 }}><Play size={14} color={colors.white} fill={colors.white} /></View> : null}
              </Pressable>
            ))}
          </ScrollView>
          <IconButton icon={X} label="Hide recent media" size={16} box={30} color={colors.textSecondary} onPress={closeRecent} />
        </View>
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
            onFocus={() => { setEmojiOpen(false); lookForRecent(); }}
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
          scaleTo={0.88}
          accessibilityRole="button"
          accessibilityLabel={hasText ? (editing ? 'Save edit' : 'Send message') : 'Record voice message'}
          style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' }}
        >
          <PopOnChange trigger={hasText} peak={1.2}>
            {hasText ? <SendHorizontal size={22} color={colors.white} /> : <Mic size={22} color={colors.white} />}
          </PopOnChange>
        </PressableScale>
      </View>
      {emojiOpen ? (
        <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingTop: 10, paddingBottom: bottomInset + 6 }}>
          {EMOJI.map((e) => (
            <Pressable key={e} onPress={() => insertEmoji(e)} accessibilityLabel={`Insert ${e}`} style={({ pressed }) => ({ width: '14.28%', height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.08)' : 'transparent' })}>
              <AppText style={{ fontSize: 26, lineHeight: 32 }}>{e}</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
    </View>
  );
}
