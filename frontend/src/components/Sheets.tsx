import React, { useEffect, useRef, useState } from 'react';
import { Animated, Easing, Modal, PanResponder, Pressable, ScrollView, StyleSheet, View, useAnimatedValue, useWindowDimensions } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { LinearGradient } from 'expo-linear-gradient';
import { BarChart3, Camera, Check, FileText, Image as ImageIcon, MapPin, UserRound, type LucideIcon } from 'lucide-react-native';
import { colors, fonts, radii, rgba } from '@/theme';
import { AppText } from './AppText';
import { motionOff, PressableScale } from './Motion';
import { useKeyboardHeight } from '@/lib/useKeyboardVisible';
import { useSticky } from '@/lib/useSticky';
import { t, type TKey } from '@/i18n';

/** Height of the on-screen keyboard. A sheet lives in its own (edge-to-edge) Modal window, which Android does not
 *  resize for the keyboard — so the sheet lifts itself by this much. */
export { useKeyboardHeight };

/** Mount/unmount with an exit animation. Returns [mounted, progress 0→1]. */
function usePresence(visible: boolean, { inMs = 0, outMs = 200 }: { inMs?: number; outMs?: number } = {}) {
  const [mounted, setMounted] = useState(visible);
  if (visible && !mounted) setMounted(true);
  const p = useAnimatedValue(0);
  useEffect(() => {
    // reduce motion: sheets and dialogs appear / disappear at once, without sliding or scaling
    const off = motionOff();
    if (visible) {
      p.setValue(0);
      (inMs || off
        ? Animated.timing(p, { toValue: 1, duration: off ? 0 : inMs, easing: Easing.out(Easing.cubic), useNativeDriver: true })
        : Animated.spring(p, { toValue: 1, useNativeDriver: true, speed: 16, bounciness: 4 })
      ).start();
    } else {
      Animated.timing(p, { toValue: 0, duration: off ? 0 : outMs, easing: Easing.in(Easing.cubic), useNativeDriver: true }).start(({ finished }) => {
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
  // swipe down on the handle / title to dismiss (the list below keeps its own scrolling)
  const drag = useAnimatedValue(0);
  const closeRef = useRef(onClose);
  useEffect(() => { closeRef.current = onClose; });
  useEffect(() => { if (visible) drag.setValue(0); }, [visible, drag]);
  // a swipe that passes the threshold bumps this; the effect then calls the latest onClose
  const [dismissed, setDismissed] = useState(0);
  useEffect(() => { if (dismissed) closeRef.current(); }, [dismissed]);
  const [pan] = useState(() => PanResponder.create({
    onMoveShouldSetPanResponder: (_, g) => g.dy > 6 && Math.abs(g.dy) > Math.abs(g.dx),
    onPanResponderMove: (_, g) => drag.setValue(Math.max(0, g.dy)),
    onPanResponderRelease: (_, g) => {
      if (g.dy > 90 || g.vy > 0.9) setDismissed((n) => n + 1);
      else Animated.spring(drag, { toValue: 0, useNativeDriver: true, speed: 20, bounciness: 4 }).start();
    },
    onPanResponderTerminate: () => Animated.spring(drag, { toValue: 0, useNativeDriver: true }).start(),
  }));
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <View style={{ flex: 1, justifyContent: 'flex-end', paddingBottom: kb }}>
        <Animated.View style={[StyleSheet.absoluteFill, { backgroundColor: 'rgba(0,0,0,0.7)', opacity: p }]}>
          <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={t('common.close')} />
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
            transform: [{ translateY: Animated.add(p.interpolate({ inputRange: [0, 1], outputRange: [520, 0], extrapolateLeft: 'clamp' }), drag) }],
          }}
        >
          <View {...pan.panHandlers} accessibilityHint={t('chat.swipeDownToClose')}>
            <View style={{ width: 40, height: 4, borderRadius: 2, backgroundColor: colors.borderStrong, alignSelf: 'center', marginTop: 10, marginBottom: title ? 6 : 12 }} />
            {title ? <AppText variant="title" style={{ paddingHorizontal: 20, paddingBottom: 10 }}>{title}</AppText> : null}
          </View>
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
            style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 20, paddingVertical: 14, backgroundColor: pressed ? colors.pressed : 'transparent' })}
          >
            <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: on ? colors.accentText : colors.control, alignItems: 'center', justifyContent: 'center' }}>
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
  const { height } = useWindowDimensions();
  const y = top ?? insets.top + 54;
  const [mounted, p] = usePresence(visible, { inMs: 160, outMs: 120 });
  if (!mounted) return null;
  return (
    <Modal visible transparent animationType="none" onRequestClose={onClose} statusBarTranslucent navigationBarTranslucent>
      <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onClose} accessibilityLabel={t('chat.closeMenu')} />
      <Animated.View
        accessibilityViewIsModal
        style={{
          position: 'absolute', right: 10, top: y, maxHeight: Math.max(160, height - y - insets.bottom - 12), minWidth: 220, maxWidth: 290, paddingVertical: 6,
          backgroundColor: colors.raised, borderRadius: 16, borderWidth: 1, borderColor: colors.border,
          shadowColor: '#000', shadowOpacity: 0.5, shadowRadius: 20, shadowOffset: { width: 0, height: 10 }, elevation: 16,
          opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.92, 1] }) }, { translateY: p.interpolate({ inputRange: [0, 1], outputRange: [-8, 0] }) }],
        }}
      >
        <ScrollView bounces={false} style={{ flexGrow: 0, flexShrink: 1 }}>
        {items.map((it) => {
          const Icon = it.icon;
          return (
            <Pressable
              key={it.label}
              onPress={() => { onClose(); setTimeout(it.onPress, 130); }}
              accessibilityRole="menuitem"
              style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}
            >
              {Icon ? <Icon size={19} color={it.danger ? colors.danger : colors.textSecondary} /> : null}
              <AppText style={{ flex: 1, fontSize: 15 }} color={it.danger ? colors.danger : colors.text} numberOfLines={1}>{it.label}</AppText>
              {it.checked ? <Check size={17} color={colors.accentText} /> : null}
            </Pressable>
          );
        })}
        </ScrollView>
      </Animated.View>
    </Modal>
  );
}

/* ------------------------------------------------------------------ */
/* Attachment sheet                                                     */
/* ------------------------------------------------------------------ */
const ATTACH: { key: string; label: TKey; icon: LucideIcon; c: string }[] = [
  { key: 'document', label: 'common.document', icon: FileText, c: '#7C3AED' },
  { key: 'camera', label: 'composer.camera', icon: Camera, c: '#E11D48' },
  { key: 'gallery', label: 'composer.gallery', icon: ImageIcon, c: '#2563EB' },
  { key: 'location', label: 'common.location', icon: MapPin, c: '#059669' },
  { key: 'contact', label: 'common.contact', icon: UserRound, c: '#0891B2' },
  { key: 'poll', label: 'common.poll', icon: BarChart3, c: '#D97706' },
];

export function AttachSheet({ visible, onClose, onPick }: { visible: boolean; onClose: () => void; onPick: (key: string, label: string) => void }) {
  return (
    <BottomSheet visible={visible} onClose={onClose}>
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: 12, paddingBottom: 8, rowGap: 22 }}>
        {ATTACH.map((a) => {
          const Icon = a.icon;
          return (
            <View key={a.key} style={{ width: '33.33%', alignItems: 'center' }}>
              <PressableScale onPress={() => onPick(a.key, t(a.label))} style={{ alignItems: 'center', gap: 8 }} accessibilityLabel={t(a.label)} accessibilityRole="button">
                <LinearGradient colors={[a.c, `${a.c}99`]} start={{ x: 0, y: 0 }} end={{ x: 1, y: 1 }} style={{ width: 58, height: 58, borderRadius: 29, alignItems: 'center', justifyContent: 'center' }}>
                  <Icon size={25} color={colors.white} />
                </LinearGradient>
                <AppText style={{ fontFamily: fonts.medium, fontSize: 12.5 }} color={colors.textSecondary}>{t(a.label)}</AppText>
              </PressableScale>
            </View>
          );
        })}
      </View>
    </BottomSheet>
  );
}

/* ------------------------------------------------------------------ */
/* Confirm dialog (WhatsApp-style centred alert) — scale + fade in      */
/* ------------------------------------------------------------------ */
export interface ConfirmOption { label: string; value: boolean; onChange: (v: boolean) => void }

export function ConfirmDialog({ visible, title, message, confirmLabel, cancelLabel = t('common.cancel'), destructive = true, option, onConfirm, onCancel }: {
  visible: boolean;
  title: string;
  message?: string;
  confirmLabel: string;
  cancelLabel?: string;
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
          <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel={t('common.cancel')} />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={{
            width: '100%', maxWidth: 360, maxHeight: '85%', backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border,
            paddingTop: 22, paddingHorizontal: 22, paddingBottom: 10,
            opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
          }}
        >
          {/* scrolls when the phone's font size makes a long message taller than the screen; buttons stay pinned */}
          <ScrollView bounces={false} style={{ flexGrow: 0, flexShrink: 1 }}>
            <AppText variant="title" style={{ fontSize: 17.5 }}>{sticky.title}</AppText>
            {sticky.message ? <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{sticky.message}</AppText> : null}
          </ScrollView>
          {sticky.option ? (
            <Pressable
              onPress={() => sticky.option!.onChange(!option?.value)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: !!option?.value }}
              style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginTop: 16 }}
            >
              <View style={{ width: 20, height: 20, borderRadius: 6, borderWidth: 2, borderColor: option?.value ? colors.accent : colors.control, backgroundColor: option?.value ? colors.accent : 'transparent', alignItems: 'center', justifyContent: 'center' }}>
                {option?.value ? <Check size={12} color={colors.white} strokeWidth={3.5} /> : null}
              </View>
              <AppText style={{ fontSize: 14.5 }}>{sticky.option.label}</AppText>
            </Pressable>
          ) : null}
          <View style={{ flexDirection: 'row', justifyContent: 'flex-end', gap: 4, marginTop: 18 }}>
            <Pressable onPress={onCancel} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>{cancelLabel}</AppText>
            </Pressable>
            <Pressable onPress={onConfirm} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? (destructive ? rgba(colors.danger, 0.14) : rgba(colors.accentText, 0.16)) : 'transparent' })}>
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
          <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={onCancel} accessibilityLabel={t('common.cancel')} />
        </Animated.View>
        <Animated.View
          accessibilityViewIsModal
          accessibilityRole="alert"
          style={{
            width: '100%', maxWidth: 360, maxHeight: '85%', backgroundColor: colors.raised, borderRadius: 22, borderWidth: 1, borderColor: colors.border,
            paddingTop: 22, paddingHorizontal: 22, paddingBottom: 10,
            opacity: p, transform: [{ scale: p.interpolate({ inputRange: [0, 1], outputRange: [0.9, 1] }) }],
          }}
        >
          {/* scrolls when the phone's font size makes a long message taller than the screen; buttons stay pinned */}
          <ScrollView bounces={false} style={{ flexGrow: 0, flexShrink: 1 }}>
            <AppText variant="title" style={{ fontSize: 17.5 }}>{sticky.title}</AppText>
            {sticky.message ? <AppText color={colors.textSecondary} style={{ marginTop: 8, fontSize: 14.5, lineHeight: 21 }}>{sticky.message}</AppText> : null}
          </ScrollView>
          <View style={{ alignItems: 'flex-end', marginTop: 14 }}>
            {[...sticky.choices, { label: t('common.cancel'), onPress: onCancel }].map((c: DialogChoice) => (
              <Pressable key={c.label} onPress={c.onPress} accessibilityRole="button"
                style={({ pressed }) => ({ paddingHorizontal: 14, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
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

/** WhatsApp-style single-choice dialog: radio list + Cancel / OK. The choice applies only on OK (Cancel / back /
 *  tapping outside keep the old value). */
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
          <Pressable accessibilityRole="button" style={StyleSheet.absoluteFill} onPress={cancel} accessibilityLabel={t('common.cancel')} />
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
                  style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 16, paddingHorizontal: 22, paddingVertical: 13, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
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
            <Pressable onPress={cancel} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? colors.pressed : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>{t('common.cancel')}</AppText>
            </Pressable>
            <Pressable onPress={() => { setChoice(null); onOk(picked); }} accessibilityRole="button" style={({ pressed }) => ({ paddingHorizontal: 16, paddingVertical: 11, borderRadius: 12, backgroundColor: pressed ? rgba(colors.accentText, 0.16) : 'transparent' })}>
              <AppText style={{ fontFamily: fonts.semibold, fontSize: 14.5 }} color={colors.accentText}>{t('common.ok')}</AppText>
            </Pressable>
          </View>
        </Animated.View>
      </View>
    </Modal>
  );
}
