import React, { useEffect, useState } from 'react';
import { Animated, Easing, Keyboard, Modal, Pressable, ScrollView, StyleSheet, View, useAnimatedValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import {
  Camera, Check, Copy, FileText, Forward, Image as ImageIcon, Info, ListChecks, Pencil, Pin, Plus, Reply, Star, Trash2, X, type LucideIcon,
} from 'lucide-react-native';
import type { Message } from '@/data/types';
import { colors, fonts, radii } from '@/theme';
import { AppText } from './AppText';
import { nowMs } from '@/lib/time';
import { MessageBubble } from './MessageBubble';
import { PressableScale } from './Motion';
import { MORE_REACTIONS, QUICK_REACTIONS } from '@/lib/emoji';
import { useChatSettings } from '@/lib/chatSettings';

/** Keeps the last non-null value so closing sheets/menus can animate out with their content. */
function useSticky<T>(value: T | null): T | null {
  const [kept, setKept] = useState(value);
  if (value !== null && value !== kept) setKept(value);
  return value ?? kept;
}

/** Mount/unmount with an exit animation. Returns [mounted, progress 0→1]. */
/**
 * Height of the on-screen keyboard. A sheet lives in its own (edge-to-edge) Modal window, which
 * Android does not resize for the keyboard — so the sheet lifts itself by this much.
 */
export function useKeyboardHeight() {
  const [h, setH] = useState(0);
  useEffect(() => {
    const show = Keyboard.addListener('keyboardDidShow', (e) => setH(e.endCoordinates.height));
    const hide = Keyboard.addListener('keyboardDidHide', () => setH(0));
    return () => { show.remove(); hide.remove(); };
  }, []);
  return h;
}

function usePresence(visible: boolean, { inMs = 0, outMs = 200 }: { inMs?: number; outMs?: number } = {}) {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const p = useAnimatedValue(0);
  useEffect(() => {
    if (visible) {
      p.setValue(0);
      (inMs
        ? Animated.timing(p, { toValue: 1, duration: inMs, easing: Easing.out(Easing.cubic), useNativeDriver: true })
        : Animated.spring(p, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: 4 })
      ).start();
    } else {
      Animated.timing(p, { toValue: 0, duration: outMs, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
        if (finished) setMounted(false);
      });
    }
  }, [visible, p, inMs, outMs]);
  return [mounted, p] as const;
}

/* ------------------------------------------------------------------ */
/* Base bottom sheet: fading scrim + sliding panel (animates in AND out) */
/* ------------------------------------------------------------------ */
export function BottomSheet({ visible, onClose, children, above, title }: { visible: boolean; onClose: () => void; children: React.ReactNode; above?: React.ReactNode; title?: string }) {
  const insets = useSafeAreaInsets();
  const [mounted, p] = usePresence(visible);
  const kb = useKeyboardHeight();
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end', paddingBottom: kb }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)', opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close" />
        </Animated.View>
        {above ? (
          <Animated.View pointerEvents="box-none" style={{ opacity: p, transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [40, 0] }) }] }}>
            {above}
          </Animated.View>
        ) : null}
        <Animated.View
          accessibilityViewIsModal
          style={{
            backgroundColor: colors.surface, borderTopLeftRadius: radii.sheet, borderTopRightRadius: radii.sheet, borderTopWidth: 1, borderColor: colors.border,
            paddingBottom: (kb ? 0 : insets.bottom) + 12, maxHeight: kb ? '92%' : '85%',
            transform: [{ translateY: p.interpolate({ inputRange: [0, 1], outputRange: [520, 0], extrapolateLeft: 'clamp' }) }],
          }}
        >
          <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, alignSelf: 'center', marginTop: 10, marginBottom: title ? 6 : 12 }} />
          {title ? <AppText variant="title" style={{ paddingHorizontal: 20, paddingBottom: 10 }}>{title}</AppText> : null}
          {children}
        </Animated.View>
      </View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Radio picker sheet (privacy levels etc.)                             */
/* ------------------------------------------------------------------ */
export function OptionSheet<T extends string>({ visible, title, options, value, onSelect, onClose }: {
  visible: boolean; title: string; options: { value: T; label: string; sub?: string }[]; value: T; onSelect: (v: T) => void; onClose: () => void;
}) {
  return (
    <BottomSheet visible={visible} onClose={onClose} title={title}>
      {options.map((o) => {
        const on = o.value === value;
        return (
          <Pressable
            key={o.value}
            onPress={() => { onSelect(o.value); onClose(); }}
            accessibilityRole="radio"
            accessibilityState={{ checked: on }}
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : 'transparent' })}
          >
            <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accentText : colors.borderStrong, alignItems: 'center', justifyContent: 'center' }}>
              {on ? <View style={{ width: 10, height: 10, borderRadius: 5, backgroundColor: colors.accentText }} /> : null}
            </View>
            <View style={{ flex: 1 }}>
              <AppText style={{ fontSize: 15.5 }}>{o.label}</AppText>
              {o.sub ? <AppText variant="caption" color={colors.textSecondary}>{o.sub}</AppText> : null}
            </View>
          </Pressable>
        );
      })}
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ */
/* ⋮ overflow menu (top-right popover)                                  */
/* ------------------------------------------------------------------ */
export interface MenuItem { label: string; icon?: LucideIcon; onPress: () => void; danger?: boolean; checked?: boolean }

export function PopupMenu({ visible, onClose, items, top }: { visible: boolean; onClose: () => void; items: MenuItem[]; top?: number }) {
  const insets = useSafeAreaInsets();
  const [mounted, p] = usePresence(visible, { inMs: 160, outMs: 120 });
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel="Close menu" />
      <Animated.View
        accessibilityViewIsModal
        style={{
          position: 'absolute', right: 10, top: top ?? insets.top + 54, minWidth: 220, maxWidth: 290, paddingVertical: 6,
          backgroundColor: colors.raised, borderRadius: 16, borderWidth: 1, borderColor: colors.border,
          shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 16,
          opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }, { translateY: p.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
        }}
      >
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <Pressable
              key={it.label}
              onPress={() => { onClose(); setTimeout(it.onPress, 130); }}
              accessibilityRole="menuitem"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.06)' : 'transparent' })}
            >
              {Icon ? <Icon size={19} color={it.danger ? colors.danger : colors.textSecondary} /> : null}
              <AppText style={{ flex: 1, fontSize: 15 }} color={it.danger ? colors.danger : colors.text} numberOfLines={1}>{it.label}</AppText>
              {it.checked ? <Check size={17} color={colors.accentText} /> : null}
            </Pressable>
          );
        })}
      </Animated.View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Attachment sheet                                                     */
/* ------------------------------------------------------------------ */
const ATTACH: { key: string; label: string; icon: LucideIcon; c: string }[] = [
  { key: 'document', label: 'Document', icon: FileText, c: '#7C3AED' },
  { key: 'camera', label: 'Camera', icon: Camera, c: '#E11D48' },
  { key: 'gallery', label: 'Gallery', icon: ImageIcon, c: '#2563EB' },
  // (Location, Contact and Poll aren't built yet: no tiles that only say "coming soon")
];

export function AttachSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (key: string, label: string) => void }) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingBottom: 8, rowGap: 22 }}>
        {ATTACH.map((a) => {
          const Icon = a.icon;
          return (
            <View key={a.key} style={{ width: '33.33%', alignItems: 'center' }}>
              <PressableScale onPress={() => onPick(a.key, a.label)} style={{ alignItems: 'center', gap: 8 }} accessibilityLabel={a.label} accessibilityRole="button">
                <LinearGradient colors={[a.c, `${a.c}99`]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon size={25} color={colors.white} />
                </LinearGradient>
                <AppText style={{ fontFamily: fonts.medium, fontSize: 12.5 }} color={colors.textSecondary}>{a.label}</AppText>
              </PressableScale>
            </View>
          );
        })}
      </View>
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ */
/* Long-press message action sheet                                      */
/* ------------------------------------------------------------------ */
export type MessageAction = 'reply' | 'forward' | 'copy' | 'star' | 'edit' | 'pin' | 'info' | 'select' | 'deleteMe' | 'deleteAll';
export { MORE_REACTIONS, QUICK_REACTIONS };

export function MessageActionSheet({ message, isGroup, onClose, onAction, onReact }: {
  message: Message | null; isGroup?: boolean; onClose: () => void; onAction: (a: MessageAction, m: Message) => void; onReact: (emoji: string, m: Message) => void;
}) {
  const m = useSticky(message);
  const [more, setMore] = useState(false);
  // Settings › Chats › Default reactions (the rest stay under +)
  const { reactions } = useChatSettings();
  const [lastId, setLastId] = useState<string | undefined>(undefined);
  if (message && message.id !== lastId) { setLastId(message.id); setMore(false); }

  const mine = m?.senderId === 'me';
  const canEdit = !!m && mine && m.kind === 'text' && !m.deleted && nowMs() - m.createdAt < 15 * 60_000;
  const canCopy = !!m && !m.deleted && !!(m.text || m.caption);
  const myReaction = m?.reactions?.find((r) => r.mine)?.emoji;
  const quick: { a: MessageAction; label: string; icon: LucideIcon; hide?: boolean }[] = [
    { a: 'reply', label: 'Reply', icon: Reply, hide: m?.deleted },
    { a: 'forward', label: 'Forward', icon: Forward, hide: m?.deleted },
    { a: 'copy', label: 'Copy', icon: Copy, hide: !canCopy },
    { a: 'star', label: m?.starred ? 'Unstar' : 'Star', icon: Star, hide: m?.deleted },
  ];
  const list: { a: MessageAction; label: string; sub?: string; icon: LucideIcon; danger?: boolean; hide?: boolean }[] = [
    { a: 'edit', label: 'Edit', sub: 'Available for 15 min after sending', icon: Pencil, hide: !canEdit },
    { a: 'pin', label: 'Pin message', icon: Pin, hide: m?.deleted },
    { a: 'select', label: 'Select', sub: 'Pick several to forward, star or delete', icon: ListChecks },
    { a: 'info', label: 'Message info', icon: Info, hide: !mine || m?.deleted },
    { a: 'deleteMe', label: 'Delete for me', icon: Trash2 },
    { a: 'deleteAll', label: 'Delete for everyone', icon: Trash2, danger: true, hide: !mine || m?.deleted },
  ];

  const emojiBtn = (e: string) => (
    <Pressable
      key={e}
      onPress={() => m && onReact(e, m)}
      style={({ pressed }) => ({ width: 40, height: 40, borderRadius: 20, alignItems: 'center', justifyContent: 'center', backgroundColor: e === myReaction ? 'rgba(224,87,127,0.25)' : pressed ? 'rgba(255,255,255,0.1)' : 'transparent' })}
      accessibilityLabel={e === myReaction ? `Remove reaction ${e}` : `React ${e}`}
    >
      <AppText style={{ fontSize: 24, lineHeight: 30 }}>{e}</AppText>
    </Pressable>
  );

  return (
    <BottomSheet
      visible={!!message}
      onClose={onClose}
      above={
        m && !m.deleted ? (
          <View style={{ paddingHorizontal: 12, paddingBottom: 14, gap: 10, alignItems: mine ? 'flex-end' : 'flex-start' }} pointerEvents="box-none">
            <View style={{ maxWidth: '100%', backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: more ? 22 : 999, paddingHorizontal: 8, paddingVertical: 6 }}>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 2 }}>
                {reactions.map(emojiBtn)}
                <Pressable
                  onPress={() => setMore((v) => !v)}
                  accessibilityLabel={more ? 'Fewer reactions' : 'More reactions'}
                  style={({ pressed }) => ({ width: 36, height: 36, borderRadius: 18, backgroundColor: pressed || more ? 'rgba(255,255,255,0.18)' : 'rgba(255,255,255,0.1)', alignItems: 'center', justifyContent: 'center' })}
                >
                  {more ? <X size={17} color={colors.text} /> : <Plus size={18} color={colors.textSecondary} />}
                </Pressable>
              </View>
              {more ? (
                <ScrollView horizontal showsHorizontalScrollIndicator={false} style={{ marginTop: 4, maxWidth: 6 * 42 + 40 }} contentContainerStyle={{ gap: 2 }}>
                  {[...QUICK_REACTIONS, ...MORE_REACTIONS].filter((e) => !reactions.includes(e)).map(emojiBtn)}
                </ScrollView>
              ) : null}
            </View>
            <View style={{ width: '100%' }} pointerEvents="none">
              <MessageBubble message={{ ...m, reactions: [] }} isGroup={isGroup} preview />
            </View>
          </View>
        ) : null
      }
    >
      {m ? (
        <>
          {quick.some((q) => !q.hide) ? (
            <View style={{ flexDirection: 'row', gap: 8, paddingHorizontal: 16, paddingBottom: 12 }}>
              {quick.filter((q) => !q.hide).map((q) => {
                const Icon = q.icon;
                return (
                  <Pressable key={q.a} onPress={() => onAction(q.a, m)} style={({ pressed }) => ({ flex: 1, alignItems: 'center', gap: 6, paddingVertical: 12, borderRadius: 16, backgroundColor: pressed ? 'rgba(255,255,255,0.09)' : 'rgba(255,255,255,0.05)' })}>
                    <Icon size={20} color={colors.text} fill={q.a === 'star' && m.starred ? colors.text : 'none'} />
                    <AppText style={{ fontFamily: fonts.medium, fontSize: 12 }}>{q.label}</AppText>
                  </Pressable>
                );
              })}
            </View>
          ) : null}
          <View style={{ borderTopWidth: 1, borderTopColor: colors.border }}>
            {list.filter((l) => !l.hide).map((l) => {
              const Icon = l.icon;
              return (
                <Pressable key={l.a} onPress={() => onAction(l.a, m)} style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.04)' : 'transparent' })}>
                  <Icon size={20} color={l.danger ? colors.danger : colors.textSecondary} />
                  <View>
                    <AppText style={{ fontFamily: l.danger ? fonts.medium : fonts.regular, fontSize: 15 }} color={l.danger ? colors.danger : colors.text}>{l.label}</AppText>
                    {l.sub ? <AppText variant="caption" color={colors.textSecondary} style={{ fontSize: 12 }}>{l.sub}</AppText> : null}
                  </View>
                </Pressable>
              );
            })}
          </View>
        </>
      ) : null}
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ */
/* Confirm dialog (WhatsApp-style centred alert) — scale + fade in      */
/* ------------------------------------------------------------------ */
export interface ConfirmOption { label: string; value: boolean; onChange: (v: boolean) => void }

export function ConfirmDialog({ visible, title, message, confirmLabel, destructive = true, option, onConfirm, onCancel }: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  destructive?: boolean;
  /** optional checkbox row, e.g. "Keep starred messages" */
  option?: ConfirmOption;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const [mounted, p] = usePresence(visible, { inMs: 170, outMs: 130 });
  const sticky = useSticky(visible ? { title, message, confirmLabel, option } : null);
  if (!mounted || !sticky) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onCancel} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)', opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel="Cancel" />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={{
            width: '100%', maxWidth: 360, backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border,
            paddingTop: 22, paddingHorizontal: 22, paddingBottom: 10,
            opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
          }}
        >
          <AppText variant="title" style={{ fontSize: 17.5 }}>{sticky.title}</AppText>
          {sticky.message ? <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{sticky.message}</AppText> : null}
          {sticky.option ? (
            <Pressable
              onPress={() => sticky.option!.onChange(!option?.value)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: !!option?.value }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16 }}
            >
              <View style={{ width: 20, height: 20, borderRadius: 6, borderWidth: 2, borderColor: option?.value ? colors.accent : '#5A5A66', backgroundColor: option?.value ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {option?.value ? <Check size={12} color={colors.white} strokeWidth={3.5} /> : null}
              </View>
              <AppText style={{ fontSize: 14.5 }}>{sticky.option.label}</AppText>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 4, marginTop: 18 }}>
            <Pressable onPress={onCancel} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.06)' : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>Cancel</AppText>
            </Pressable>
            <Pressable onPress={onConfirm} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? (destructive ? 'rgba(244,63,94,0.14)' : 'rgba(224,87,127,0.16)') : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={destructive ? colors.danger : colors.accentText}>{sticky.confirmLabel}</AppText>
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

export interface DialogChoice { label: string; onPress: () => void; danger?: boolean }

/** WhatsApp-style dialog with stacked, right-aligned choices (e.g. Delete for everyone / Delete for me / Cancel). */
export function ChoiceDialog({ visible, title, message, choices, onCancel }: {
  visible: boolean;
  title: string;
  message?: string;
  choices: DialogChoice[];
  onCancel: () => void;
}) {
  const [mounted, p] = usePresence(visible, { inMs: 170, outMs: 130 });
  const sticky = useSticky(visible ? { title, message, choices } : null);
  if (!mounted || !sticky) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onCancel} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)', opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel="Cancel" />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={{
            width: '100%', maxWidth: 360, backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border,
            paddingTop: 22, paddingHorizontal: 22, paddingBottom: 10,
            opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
          }}
        >
          <AppText variant="title" style={{ fontSize: 17.5 }}>{sticky.title}</AppText>
          {sticky.message ? <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{sticky.message}</AppText> : null}
          <View style={{ alignItems: 'flex-end', marginTop: 14 }}>
            {[...sticky.choices, { label: 'Cancel', onPress: onCancel }].map((c: DialogChoice) => (
              <Pressable key={c.label} onPress={c.onPress} accessibilityRole="button"
                style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.06)' : 'transparent' })}>
                <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={c.danger ? colors.danger : colors.accentText}>{c.label}</AppText>
              </Pressable>
            ))}
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}

export interface RadioDialogOption<T extends string> { key: T; label: string; swatch?: string | null }

/**
 * WhatsApp-style single-choice dialog: radio list + Cancel / OK. The choice applies only on OK
 * (Cancel / back / tapping outside keep the old value).
 */
export function RadioDialog<T extends string>({ visible, title, options, value, onOk, onCancel }: {
  visible: boolean;
  title: string;
  options: RadioDialogOption<T>[];
  value: T;
  onOk: (v: T) => void;
  onCancel: () => void;
}) {
  const [mounted, p] = usePresence(visible, { inMs: 170, outMs: 130 });
  /** what's ticked while open (null = the current value); forgotten on Cancel / OK */
  const [choice, setChoice] = useState<T | null>(null);
  const picked = choice ?? value;
  const setPicked = (v: T) => setChoice(v);
  const cancel = () => { setChoice(null); onCancel(); };
  const sticky = useSticky(visible ? { title, options } : null);
  if (!mounted || !sticky) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={cancel} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, alignItems: 'center', justifyContent: 'center', padding: 28 }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)', opacity: p }]}>
          <Pressable style={StyleSheet.absoluteFill} onPress={cancel} accessibilityLabel="Cancel" />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          style={{
            width: '100%', maxWidth: 360, maxHeight: '85%', backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border,
            paddingTop: 22, paddingBottom: 10,
            opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
          }}
        >
          <AppText variant="title" style={{ fontSize: 17.5, paddingHorizontal: 22, marginBottom: 8 }}>{sticky.title}</AppText>
          <ScrollView bounces={false} style={{ flexGrow: 0 }}>
            {sticky.options.map((o) => {
              const on = picked === o.key;
              return (
                <Pressable key={o.key} onPress={() => setPicked(o.key)} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={o.label}
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 22, paddingVertical: 13, backgroundColor: pressed ? 'rgba(255,255,255,0.05)' : 'transparent' })}>
                  <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accentText : colors.textSecondary, alignItems: 'center', justifyContent: 'center' }}>
                    {on ? <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: colors.accentText }} /> : null}
                  </View>
                  <AppText style={{ fontSize: 15.5, flex: 1 }}>{o.label}</AppText>
                  {o.swatch ? <View style={{ width: 16, height: 16, borderRadius: 8, backgroundColor: o.swatch, borderWidth: 1, borderColor: colors.border }} /> : null}
                </Pressable>
              );
            })}
          </ScrollView>
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 4, marginTop: 8, paddingHorizontal: 12 }}>
            <Pressable onPress={cancel} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? 'rgba(255,255,255,0.06)' : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>Cancel</AppText>
            </Pressable>
            <Pressable onPress={() => { setChoice(null); onOk(picked); }} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? 'rgba(224,87,127,0.16)' : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>OK</AppText>
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
