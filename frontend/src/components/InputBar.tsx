import React, { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Pressable, ScrollView, TextInput, View, type TextInputInstance } from 'react-native';
import { useFocusEffect } from 'expo-router';
import { AtSign, Ban, Camera, Hourglass, Keyboard as KeyboardIcon, Mic, Paperclip, Pencil, Reply, SendHorizontal, Smile, X } from 'lucide-react-native';
import { getPerson } from '@/data/people';
import type { Message } from '@/data/types';
import { nowMs } from '@/lib/time';
import { LIMITS } from '@/lib/validation';
import { colors, fonts } from '@/theme';
import { AppText } from './AppText';
import { Avatar } from './Avatar';
import { composerButton, micHoldAction, quoteText, stripResent } from './screenLogic';
import { IconButton } from './IconButton';
import { PopOnChange, PressableScale } from './Motion';
import { EMOJI, EMOJI_GROUPS } from '@/lib/emoji';
import { stickerSuggestionsFor, useChatSettings } from '@/lib/chatSettings';
import { useFontScale } from '@/lib/fontScale';
import { nameMentions, wrapSelection, type WrapKind } from '@/lib/textFormat';
import { countdown } from '@/lib/messageExtras';
import { useIncognitoInput } from '@/lib/incognitoKeyboard';
import { t, type TKey } from '@/i18n';

export { EMOJI };

export interface InputBarProps {
  value: string;
  onChangeText: (t: string) => void;
  onSend: (text: string) => void;
  onAttach: () => void;
  onCamera?: () => void;
  onMic?: () => void;
  /** a voice note is being recorded: the round button shows Send and sends it (onMic) */
  recording?: boolean;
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
  /** groups: typing "@" lists these members to mention */
  members?: readonly { id: string; name: string; username: string }[];
  /** group admins: typing "@" offers @everyone */
  canMentionEveryone?: boolean;
  /** group slow mode: seconds until I may send again (0 = now) */
  slowWait?: number;
  /** "Reply privately": the group the quoted message is from */
  replyFromTitle?: string;
  /** shown just above the text field (the link preview card) */
  aboveInput?: React.ReactNode;
  /** hold Send: schedule the message */
  onSendLongPress?: () => void;
  /** more tabs after the emoji groups (stickers, GIFs): `render` fills the panel */
  panelTabs?: { key: string; icon: React.ReactNode; label: string; render: () => React.ReactNode }[];
}

/** the "@…" word being typed at the cursor (start of the @, end, and what follows it) */
function atQuery(text: string, at: number): { start: number; end: number; q: string } | null {
  const m = text.slice(0, at).match(/(^|\s)@([A-Za-z0-9._]{0,24})$/);
  return m ? { start: at - m[2].length - 1, end: at, q: m[2].toLowerCase() } : null;
}

/** the "@…" word being typed at the cursor, if it could still become @everyone */
function everyoneQuery(text: string, at: number): { start: number; end: number } | null {
  const before = text.slice(0, at);
  const m = before.match(/(^|\s)@([A-Za-z]{0,8})$/);
  if (!m || !'everyone'.startsWith(m[2].toLowerCase()) || m[2].toLowerCase() === 'everyone') return null;
  return { start: at - m[2].length - 1, end: at };
}

const FORMATS: { kind: WrapKind; label: string; hint: TKey; style: object }[] = [
  { kind: 'bold', label: 'B', hint: 'composer.bold', style: { fontFamily: fonts.bold } },
  // the spaces keep Android from cutting off the slanted edge
  { kind: 'italic', label: '\u00a0I\u00a0', hint: 'composer.italic', style: { fontStyle: 'italic' } },
  { kind: 'strike', label: 'S', hint: 'composer.strikethrough', style: { textDecorationLine: 'line-through' } },
  { kind: 'mono', label: '</>', hint: 'composer.monospace', style: { fontFamily: 'monospace' } },
  { kind: 'spoiler', label: '▒▒', hint: 'composer.spoiler', style: {} },
];

/** emoji tab names (lib/emoji keys) */
export const EMOJI_GROUP_LABEL: Record<string, TKey> = {
  smileys: 'composer.emojiSmileys', people: 'composer.emojiPeople', hearts: 'composer.emojiHearts', nature: 'composer.emojiNature',
  food: 'composer.emojiFood', activity: 'composer.emojiActivity', travel: 'composer.emojiTravel', objects: 'composer.emojiObjects', symbols: 'composer.emojiSymbols',
};
export const emojiGroupLabel = (g: { key: string; label: string }) => (EMOJI_GROUP_LABEL[g.key] ? t(EMOJI_GROUP_LABEL[g.key]) : g.label);

/** Emoji · text · attach · camera, with the round mic button morphing into Send once there's text or a recording. Settings ›
 *  Chats: Enter is send (the return key sends), sticker suggestions (typing one emoji offers big versions to send). */
export function InputBar({ value, onChangeText, onSend, onAttach, onCamera, onMic, members, recording = false, attachOpen, replyTo, editing, onCancelContext, bottomInset, blockedName, onUnblock, onQuickSend, onMicHoldStart, onMicHoldEnd, onMicHoldMove, canMentionEveryone, slowWait = 0, replyFromTitle, aboveInput, onSendLongPress, panelTabs }: InputBarProps) {
  const [emojiOpen, setEmojiOpen] = useState(false);
  const [emojiGroup, setEmojiGroup] = useState(EMOJI_GROUPS[0].key);
  // hardware Back closes the emoji panel first (like WhatsApp), instead of leaving the chat
  useFocusEffect(useCallback(() => {
    if (!emojiOpen) return;
    const sub = BackHandler.addEventListener('hardwareBackPress', () => { setEmojiOpen(false); return true; });
    return () => sub.remove();
  }, [emojiOpen]));
  /** the cursor / selection in the box: emoji go in there, not at the end */
  const cursor = useRef<{ start: number; end: number } | null>(null);
  const settings = useChatSettings();
  const k = useFontScale();
  const stickers = settings.stickerSuggestions && !editing && onQuickSend ? stickerSuggestionsFor(value) : [];
  const input = useRef<TextInputInstance>(null);
  const incognito = useIncognitoInput(input);
  /** a selection in the box: the B / I / S / Mono bar shows below it */
  const [selection, setSelection] = useState<{ start: number; end: number }>({ start: 0, end: 0 });
  const hasSelection = selection.end > selection.start && selection.end <= value.length;
  const everyone = canMentionEveryone && !editing && !hasSelection ? everyoneQuery(value, selection.end) : null;
  const atWord = members?.length && !hasSelection ? atQuery(value, selection.end) : null;
  const mentionHits = atWord ? members!.filter((p) => p.username && (p.name.toLowerCase().includes(atWord.q) || p.username.toLowerCase().startsWith(atWord.q))).slice(0, 6) : [];
  /** slow mode: sending waits (an edit isn't a new message) */
  const waiting = slowWait > 0 && !editing;
  /** hold-to-record: where the finger went down, whether it is holding now, and whether this press was a hold */
  const hold = useRef<{ x: number; y: number; on: boolean; held: boolean }>({ x: 0, y: 0, on: false, held: false });
  const hasText = value.trim().length > 0;
  const button = composerButton(recording, hasText);
  const isText = button === 'sendText';
  const ctx = editing ?? replyTo;
  const remaining = LIMITS.message.max - value.length;
  // the box's newest text: a tap can land before the screen redraws with the last keystrokes
  const latest = useRef(value);
  useEffect(() => { if (value === '') latest.current = ''; }, [value]);
  // a double tap on the same text sends once; new text typed right after a send always goes
  const lastSend = useRef({ at: 0, text: '', raw: '', pending: false });
  /** what the box itself last reported (it can still hold earlier sent text the screen no longer shows) */
  const raw = useRef(value);
  const change = (v: string) => {
    raw.current = v;
    const s = lastSend.current;
    // Android can drop the "clear" if typing goes on: the sent text then comes back in front of the new
    const next = s.pending && nowMs() - s.at < 1500 ? stripResent(v, s.raw) : null;
    if (next === null) s.pending = false;
    latest.current = next ?? v;
    onChangeText(next ?? v);
  };
  const guardedSend = () => {
    const t = nowMs();
    const text = latest.current;
    if (!text.trim() || (t - lastSend.current.at < 400 && text === lastSend.current.text)) return;
    lastSend.current = { at: t, text, raw: raw.current.endsWith(text) ? raw.current : text, pending: true };
    onSend(text);
  };
  // cleared (sent): the keyboard's half-typed word is dropped too, so it can't come back into the box
  useEffect(() => { if (value === '') input.current?.clear(); }, [value]);
  // starting a reply or an edit opens the keyboard, as people expect
  const ctxId = ctx?.id;
  useEffect(() => {
    if (!ctxId) return;
    // still focused after Back hid the keyboard: focus() alone won't bring it back on Android
    if (input.current?.isFocused()) input.current.blur();
    const t = setTimeout(() => input.current?.focus(), 60);
    return () => clearTimeout(t);
  }, [ctxId]);

  if (blockedName) {
    return (
      <View style={{ paddingHorizontal: 16, paddingTop: 12, paddingBottom: bottomInset + 12, backgroundColor: colors.bg, alignItems: 'center', gap: 4 }}>
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6 }}>
          <Ban size={14} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>{t('composer.youBlocked', { name: blockedName })}</AppText>
        </View>
        <Pressable onPress={onUnblock} hitSlop={8} accessibilityRole="button" style={{ paddingVertical: 6 }}>
          <AppText style={{ fontFamily: fonts.semibold, fontSize: 14 }} color={colors.accentText}>{t('composer.tapToUnblock')}</AppText>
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
    change(next);
  };
  const emojiList = EMOJI_GROUPS.find((g) => g.key === emojiGroup)?.list ?? EMOJI;
  const format = (kind: WrapKind) => {
    const r = wrapSelection(value, selection, kind);
    if (r.text === value || r.text.length > LIMITS.message.max) return;
    change(r.text);
    cursor.current = r.selection;
    setSelection(r.selection);
    setTimeout(() => input.current?.setSelection(r.selection.start, r.selection.end), 0);
  };
  const pickMember = (username: string) => {
    if (!atWord) return;
    const tag = `@${username} `;
    const next = `${value.slice(0, atWord.start)}${tag}${value.slice(atWord.end)}`;
    if (next.length > LIMITS.message.max) return;
    const at = atWord.start + tag.length;
    change(next);
    cursor.current = { start: at, end: at };
    setSelection({ start: at, end: at });
    setTimeout(() => input.current?.setSelection(at, at), 0);
  };
  const pickEveryone = () => {
    if (!everyone) return;
    const next = `${value.slice(0, everyone.start)}@everyone ${value.slice(everyone.end)}`;
    if (next.length > LIMITS.message.max) return;
    const at = everyone.start + '@everyone '.length;
    change(next);
    cursor.current = { start: at, end: at };
    setSelection({ start: at, end: at });
    setTimeout(() => input.current?.setSelection(at, at), 0);
  };

  return (
    <View style={{ paddingHorizontal: 8, paddingTop: 8, paddingBottom: (emojiOpen ? 0 : bottomInset) + 8, backgroundColor: colors.bg }}>
      {ctx ? (
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 4, marginBottom: 6, padding: 10, borderRadius: 14, backgroundColor: colors.surface, borderLeftWidth: 3, borderLeftColor: colors.accentText }}>
          {editing ? <Pencil size={16} color={colors.accentText} /> : <Reply size={16} color={colors.accentText} />}
          <View style={{ flex: 1, minWidth: 0 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 12.5 }} color={colors.accentText} numberOfLines={1}>
              {editing ? t('composer.editMessage') : ctx.senderId === 'me' ? t('composer.replyingToYourself') : t('composer.replyingTo', { name: getPerson(ctx.senderId).name })}
              {!editing && replyFromTitle ? <AppText variant="caption" color={colors.textSecondary}>{` · ${replyFromTitle}`}</AppText> : null}
            </AppText>
            <AppText numberOfLines={3} variant="caption" color={colors.textSecondary}>
              {nameMentions(quoteText(ctx))}
            </AppText>
          </View>
          <IconButton icon={X} label={t('common.cancel')} size={18} box={32} color={colors.textSecondary} onPress={onCancelContext} />
        </View>
      ) : null}
      {stickers.length ? (
        <ScrollView horizontal keyboardShouldPersistTaps="always" showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 6, paddingHorizontal: 4, paddingBottom: 6 }}>
          {stickers.map((e) => (
            <Pressable key={e} onPress={() => onQuickSend?.(e)} accessibilityRole="button" accessibilityLabel={t('composer.sendSticker', { emoji: e })}
              style={({ pressed }) => ({ width: 64, height: 64, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
              <AppText style={{ fontSize: 40, lineHeight: 48 }}>{e}</AppText>
            </Pressable>
          ))}
        </ScrollView>
      ) : null}
      {mentionHits.length ? (
        <View style={{ marginHorizontal: 4, marginBottom: 6, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }}>
          {mentionHits.map((p) => (
            <Pressable key={p.id} onPress={() => pickMember(p.username)} accessibilityRole="button" accessibilityLabel={t('composer.mentionA11y', { name: p.name })}
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 12, paddingVertical: 8, backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <Avatar id={p.id} size={32} />
              <View style={{ flex: 1, minWidth: 0 }}>
                <AppText numberOfLines={1} style={{ fontFamily: fonts.semibold, fontSize: 14.5 }}>{p.name}</AppText>
                <AppText numberOfLines={1} variant="caption" color={colors.textSecondary}>@{p.username}</AppText>
              </View>
            </Pressable>
          ))}
        </View>
      ) : null}
      {everyone ? (
        <Pressable onPress={pickEveryone} accessibilityRole="button" accessibilityLabel={t('composer.mentionEveryoneA11y')}
          style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 10, marginHorizontal: 4, marginBottom: 6, paddingHorizontal: 12, paddingVertical: 9, borderRadius: 14, backgroundColor: pressed ? colors.raised : colors.surface, borderWidth: 1, borderColor: colors.border })}>
          <View style={{ width: 32, height: 32, borderRadius: 16, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.accentTint }}>
            <AtSign size={16} color={colors.accentText} />
          </View>
          <View style={{ flex: 1 }}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }}>@everyone</AppText>
            <AppText variant="caption" color={colors.textSecondary}>{t('composer.mentionEveryoneSub')}</AppText>
          </View>
        </Pressable>
      ) : null}
      {waiting ? (
        <View accessibilityLiveRegion="polite" style={{ flexDirection: 'row', alignItems: 'center', gap: 6, marginHorizontal: 8, marginBottom: 6 }}>
          <Hourglass size={13} color={colors.textSecondary} />
          <AppText variant="caption" color={colors.textSecondary}>{t('composer.slowModeWait', { time: countdown(slowWait) })}</AppText>
        </View>
      ) : null}
      {remaining < 200 ? (
        <AppText variant="caption" color={remaining < 50 ? colors.danger : colors.textSecondary} style={{ textAlign: 'right', marginRight: 70, marginBottom: 4 }}>
          {t('composer.charsLeft', { count: remaining })}
        </AppText>
      ) : null}
      {aboveInput}
      <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8 }}>
        <View style={{ flex: 1, minHeight: 50, flexDirection: 'row', alignItems: 'flex-end', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 26, paddingHorizontal: 4, paddingVertical: 3 }}>
          <IconButton icon={emojiOpen ? KeyboardIcon : Smile} label={emojiOpen ? t('composer.showKeyboard') : t('composer.emoji')} color={emojiOpen ? colors.accentText : colors.textSecondary} onPress={toggleEmoji} />
          <TextInput
            ref={input}
            value={value}
            onChangeText={change}
            onSelectionChange={(e) => { cursor.current = e.nativeEvent.selection; setSelection(e.nativeEvent.selection); }}
            onFocus={() => { setEmojiOpen(false); incognito.onFocus(); }}
            autoCorrect={incognito.autoCorrect}
            placeholder={t('common.message')}
            placeholderTextColor={colors.textSecondary}
            selectionColor={colors.accentText}
            multiline
            // Settings › Chats › Enter is send: the return key sends instead of starting a new line
            submitBehavior={settings.enterIsSend ? 'submit' : 'newline'}
            returnKeyType={settings.enterIsSend ? 'send' : 'default'}
            onSubmitEditing={settings.enterIsSend ? () => { if (hasText && !waiting) guardedSend(); } : undefined}
            maxLength={LIMITS.message.max}
            accessibilityLabel={t('common.message')}
            style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15.5 * k, maxHeight: 120 * k, minHeight: 42, paddingTop: 11, paddingBottom: 10, paddingHorizontal: 2, textAlignVertical: 'center' }}
          />
          <IconButton icon={attachOpen ? X : Paperclip} label={t('composer.attach')} color={attachOpen ? colors.accentText : colors.textSecondary} onPress={onAttach} />
          {!hasText ? <IconButton icon={Camera} label={t('composer.camera')} color={colors.textSecondary} onPress={onCamera} /> : null}
        </View>
        <PressableScale
          disabled={isText && waiting}
          // letting go after a hold is onPressOut's job (send, cancel or lock); onPress still comes after it
          onPress={() => {
            if (hold.current.held) return;
            if (isText || (!recording && latest.current.trim())) return guardedSend();
            // the button turns into the mic as the box clears: a quick second tap on Send isn't a voice note
            if (!recording && nowMs() - lastSend.current.at < 700) return;
            onMic?.();
          }}
          onPressIn={(e) => { hold.current = { x: e.nativeEvent.pageX, y: e.nativeEvent.pageY, on: false, held: false }; }}
          onLongPress={isText ? (onSendLongPress && !editing && !waiting ? onSendLongPress : undefined) : recording || !onMicHoldStart ? undefined : () => { hold.current.on = true; hold.current.held = true; onMicHoldStart(); }}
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
          accessibilityLabel={isText ? (editing ? t('composer.saveEdit') : t('composer.sendMessage')) : recording ? t('composer.sendVoice') : t('composer.recordVoice')}
          accessibilityHint={isText ? (onSendLongPress && !editing ? t('misc.holdToSchedule') : undefined) : recording ? undefined : t('composer.recordHint')}
          style={{ width: 50, height: 50, borderRadius: 25, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center', opacity: isText && waiting ? 0.45 : 1 }}

        >
          {/* the icon changes under a held finger: touches must land on the button, or letting go is never heard */}
          <View pointerEvents="none">
          <PopOnChange trigger={button !== 'record'} peak={1.2}>
            {button !== 'record' ? <SendHorizontal size={22} color={colors.white} /> : <Mic size={22} color={colors.white} />}
          </PopOnChange>
          </View>
        </PressableScale>
      </View>
      {/* below the box: Android draws its Cut / Copy menu above the selected text, over anything there.
          The top gap leaves room for the selection handles. */}
      {hasSelection ? (
        <View style={{ flexDirection: 'row', alignSelf: 'flex-start', gap: 4, marginHorizontal: 4, marginTop: 14, padding: 4, borderRadius: 14, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border }}>
          {FORMATS.map((f) => (
            <Pressable key={f.kind} onPress={() => format(f.kind)} accessibilityRole="button" accessibilityLabel={t(f.hint)} hitSlop={4}
              style={({ pressed }) => ({ minWidth: 44, height: 36, paddingHorizontal: 8, borderRadius: 10, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.raised : 'transparent' })}>
              <AppText style={[{ fontSize: 15 }, f.style]}>{f.label}</AppText>
            </Pressable>
          ))}
        </View>
      ) : null}
      {emojiOpen ? (
        <View style={{ paddingTop: 8, paddingBottom: bottomInset + 6 }}>
          <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="always" contentContainerStyle={{ paddingHorizontal: 4 }}
            style={{ flexGrow: 0, borderBottomWidth: 1, borderBottomColor: colors.border }}>
            {EMOJI_GROUPS.map((g) => (
              <Pressable key={g.key} onPress={() => setEmojiGroup(g.key)} accessibilityRole="tab" accessibilityLabel={emojiGroupLabel(g)} accessibilityState={{ selected: g.key === emojiGroup }}
                style={{ paddingHorizontal: 12, paddingVertical: 6, borderBottomWidth: 2, borderBottomColor: g.key === emojiGroup ? colors.accentText : 'transparent' }}>
                <AppText style={{ fontSize: 20, lineHeight: 26, opacity: g.key === emojiGroup ? 1 : 0.55 }}>{g.icon}</AppText>
              </Pressable>
            ))}
            {panelTabs?.map((x) => (
              <Pressable key={x.key} onPress={() => setEmojiGroup(`x:${x.key}`)} accessibilityRole="tab" accessibilityLabel={x.label} accessibilityState={{ selected: emojiGroup === `x:${x.key}` }}
                style={{ paddingHorizontal: 12, paddingVertical: 6, justifyContent: 'center', borderBottomWidth: 2, borderBottomColor: emojiGroup === `x:${x.key}` ? colors.accentText : 'transparent', opacity: emojiGroup === `x:${x.key}` ? 1 : 0.6 }}>
                {x.icon}
              </Pressable>
            ))}
          </ScrollView>
          {emojiGroup.startsWith('x:') ? <View style={{ height: 240 }}>{panelTabs?.find((x) => `x:${x.key}` === emojiGroup)?.render() ?? null}</View> : null}
          {emojiGroup.startsWith('x:') ? null : <ScrollView style={{ height: 240 }} keyboardShouldPersistTaps="always" nestedScrollEnabled contentContainerStyle={{ flexDirection: 'row', flexWrap: 'wrap', paddingTop: 4 }}>
            {emojiList.map((e) => (
              <Pressable accessibilityRole="button" key={e} onPress={() => insertEmoji(e)} accessibilityLabel={t('composer.insertEmoji', { emoji: e })} style={({ pressed }) => ({ width: '12.5%', height: 46, alignItems: 'center', justifyContent: 'center', borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
                <AppText style={{ fontSize: 26, lineHeight: 32 }}>{e}</AppText>
              </Pressable>
            ))}
          </ScrollView>}
        </View>
      ) : null}
    </View>
  );
}
