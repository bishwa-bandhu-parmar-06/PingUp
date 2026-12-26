import React, { useEffect, useState } from 'react';
import { Animated, Pressable, TextInput, View, type GestureResponderEvent, type StyleProp, type TextInputProps, type ViewStyle, useAnimatedValue } from 'react-native';
import { Check, Eye, EyeOff, Search, X, type LucideIcon } from 'lucide-react-native';
import { useFontScale } from '@/lib/fontScale';
import { LIMITS } from '@/lib/validation';
import { colors, fonts, radii, rgba } from '@/theme';
import { AppText, MAX_OS_FONT_SCALE } from './AppText';
import { PressableScale } from './Motion';
import { t } from '@/i18n';

/* ---------------- Toggle ---------------- */
export function Toggle({ value, onChange, label }: { value: boolean; onChange: (v: boolean) => void; label?: string }) {
  const x = useAnimatedValue(value ? 1 : 0);
  useEffect(() => {
    Animated.spring(x, { toValue: value ? 1 : 0, useNativeDriver: false, bounciness: 8, speed: 18 }).start();
  }, [value, x]);
  return (
    <Pressable onPress={() => onChange(!value)} accessibilityRole="switch" accessibilityState={{ checked: value }} accessibilityLabel={label} hitSlop={8}>
      <Animated.View
        style={{
          width: 46, height: 28, borderRadius: 14, padding: 4,
          backgroundColor: x.interpolate({ inputRange: [0, 1], outputRange: [colors.borderStrong, colors.accent] }),
        }}
      >
        <Animated.View
          style={{
            width: 20, height: 20, borderRadius: 10, backgroundColor: x.interpolate({ inputRange: [0, 1], outputRange: [colors.text, colors.white] }),
            transform: [{ translateX: x.interpolate({ inputRange: [0, 1], outputRange: [0, 18] }) }],
          }}
        />
      </Animated.View>
    </Pressable>
  );
}

/* ---------------- Checkbox ---------------- */
export function Checkbox({ value, onChange, round, label }: { value: boolean; onChange?: (v: boolean) => void; round?: boolean; /** what it ticks, for screen readers */ label: string }) {
  return (
    <Pressable onPress={() => onChange?.(!value)} hitSlop={8} accessibilityRole="checkbox" accessibilityState={{ checked: value }} accessibilityLabel={label}>
      <View
        style={{
          width: round ? 24 : 20, height: round ? 24 : 20, borderRadius: round ? 12 : 6, borderWidth: 2,
          borderColor: value ? colors.accent : colors.control, backgroundColor: value ? colors.accent : 'transparent',
          alignItems: 'center', justifyContent: 'center',
        }}
      >
        {value ? <Check size={round ? 14 : 12} color={colors.white} strokeWidth={3.5} /> : null}
      </View>
    </Pressable>
  );
}

/* ---------------- Radio ---------------- */
export function RadioRow({ label, sub, selected, onPress, icon }: { label: string; sub?: string; selected: boolean; onPress: () => void; icon?: React.ReactNode }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ selected }} style={({ pressed }) => [rowStyle, pressed && { backgroundColor: colors.pressed }]}>
      <View style={{ width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: selected ? colors.accentText : colors.control, alignItems: 'center', justifyContent: 'center' }}>
        {selected ? <View style={{ width: 11, height: 11, borderRadius: 6, backgroundColor: colors.accentText }} /> : null}
      </View>
      <View style={{ flex: 1, flexDirection: 'row', alignItems: 'center', gap: 8 }}>
        {icon}
        <View style={{ flex: 1 }}>
          <AppText>{label}</AppText>
          {sub ? <AppText variant="caption" color={colors.textSecondary}>{sub}</AppText> : null}
        </View>
      </View>
    </Pressable>
  );
}

/* ---------------- Chip ---------------- */
export function Chip({ label, active, onPress, onLongPress, icon, accessibilityLabel }: { label?: string; active?: boolean; onPress?: () => void; onLongPress?: (e: GestureResponderEvent) => void; icon?: React.ReactNode; accessibilityLabel?: string }) {
  return (
    <Pressable
      onPress={onPress}
      onLongPress={onLongPress}
      accessibilityRole="button"
      accessibilityLabel={accessibilityLabel ?? label}
      accessibilityState={{ selected: !!active }}
      style={{
        minHeight: 34, paddingHorizontal: 14, borderRadius: radii.pill, justifyContent: 'center', borderWidth: 1,
        backgroundColor: active ? colors.accentTint : colors.surface,
        borderColor: active ? rgba(colors.accentText, 0.45) : colors.border,
      }}
    >
      {icon ?? <AppText variant="label" color={active ? colors.text : colors.textSecondary}>{label}</AppText>}
    </Pressable>
  );
}

/* ---------------- Search bar ---------------- */
export function SearchBar({ placeholder = t('common.search'), value, onChangeText, autoFocus, onClose }: { placeholder?: string; value?: string; onChangeText?: (t: string) => void; autoFocus?: boolean; onClose?: () => void }) {
  const k = useFontScale();
  return (
    <View style={{ minHeight: 46, borderRadius: radii.pill, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, flexDirection: 'row', alignItems: 'center', paddingLeft: 16, paddingRight: 6, gap: 10 }}>
      <Search size={18} color={colors.textSecondary} />
      <TextInput
        value={value}
        onChangeText={onChangeText}
        placeholder={placeholder}
        placeholderTextColor={colors.textSecondary}
        selectionColor={colors.accentText}
        autoFocus={autoFocus}
        autoCorrect={false}
        autoCapitalize="none"
        returnKeyType="search"
        maxFontSizeMultiplier={MAX_OS_FONT_SCALE}
        maxLength={LIMITS.search.max}
        accessibilityLabel={placeholder}
        style={{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 * k, paddingVertical: 0 }}
      />
      {value || onClose ? (
        <Pressable accessibilityRole="button"
          onPress={() => (value ? onChangeText?.('') : onClose?.())}
          hitSlop={8}
          accessibilityLabel={value ? t('misc.clearSearch') : t('misc.closeSearch')}
          style={{ width: 34, height: 34, borderRadius: 17, alignItems: 'center', justifyContent: 'center' }}
        >
          <X size={17} color={colors.textSecondary} />
        </Pressable>
      ) : null}
    </View>
  );
}

/** "No results" placeholder for filtered lists. */
/** "Nothing here" message. It fills the free space of its screen/list and sits in the middle of it (the list or
 *  scroll view must let its content grow: contentContainerStyle={{ flexGrow: 1 }}). */
export function EmptyState({ icon: Icon = Search, title, sub, style }: { icon?: LucideIcon; title: string; sub?: string; style?: StyleProp<ViewStyle> }) {
  return (
    <View style={[{ flexGrow: 1, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 40, paddingVertical: 48, gap: 10 }, style]}>
      <View style={{ width: 64, height: 64, borderRadius: 32, backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center' }}>
        <Icon size={26} color={colors.textSecondary} />
      </View>
      <AppText variant="bodyStrong" style={{ textAlign: 'center' }}>{title}</AppText>
      {sub ? <AppText variant="caption" color={colors.textSecondary} style={{ textAlign: 'center', lineHeight: 18 }}>{sub}</AppText> : null}
    </View>
  );
}

/* ---------------- Field (labelled input) ---------------- */
export interface FieldProps extends TextInputProps {
  label?: string;
  icon?: LucideIcon;
  password?: boolean;
  right?: React.ReactNode;
  hint?: React.ReactNode;
  multiline?: boolean;
  inputRef?: React.Ref<React.ComponentRef<typeof TextInput>>;
}
export function Field({ label, icon: Icon, password, right, hint, multiline, style, inputRef, ...rest }: FieldProps) {
  const [focus, setFocus] = useState(false);
  const [hidden, setHidden] = useState(!!password);
  const k = useFontScale();
  return (
    <View>
      {label ? <AppText variant="label" color={colors.textSecondary} style={{ marginBottom: 8 }}>{label}</AppText> : null}
      <View
        style={{
          minHeight: 52, borderRadius: radii.input, backgroundColor: colors.surface, borderWidth: 1,
          borderColor: focus ? colors.accentText : colors.border, flexDirection: 'row',
          alignItems: multiline ? 'flex-start' : 'center', paddingHorizontal: 16, gap: 12,
          paddingVertical: multiline ? 12 : 0,
        }}
      >
        {Icon ? <Icon size={18} color={colors.textSecondary} style={multiline ? { marginTop: 2 } : undefined} /> : null}
        <TextInput
          maxFontSizeMultiplier={MAX_OS_FONT_SCALE}
          {...rest}
          ref={inputRef}
          multiline={multiline}
          secureTextEntry={hidden}
          onFocus={(e) => { setFocus(true); rest.onFocus?.(e); }}
          onBlur={(e) => { setFocus(false); rest.onBlur?.(e); }}
          placeholderTextColor={colors.textTertiary}
          selectionColor={colors.accentText}
          style={[{ flex: 1, color: colors.text, fontFamily: fonts.regular, fontSize: 15 * k, paddingVertical: multiline ? 0 : 14, textAlignVertical: multiline ? 'top' : 'center' }, style]}
        />
        {password ? (
          <Pressable accessibilityRole="button" onPress={() => setHidden((h) => !h)} hitSlop={10} accessibilityLabel={hidden ? t('misc.showPassword') : t('misc.hidePassword')}>
            {hidden ? <Eye size={18} color={colors.textSecondary} /> : <EyeOff size={18} color={colors.textSecondary} />}
          </Pressable>
        ) : null}
        {right}
      </View>
      {hint}
    </View>
  );
}

/* ---------------- Buttons ---------------- */
export function Button({ title, onPress, variant = 'primary', icon: Icon, style, disabled }: {
  title: string; onPress?: () => void; variant?: 'primary' | 'secondary' | 'text' | 'danger'; icon?: LucideIcon; style?: StyleProp<ViewStyle>; disabled?: boolean;
}) {
  const primary = variant === 'primary';
  const fg = primary ? colors.white : variant === 'danger' ? colors.danger : variant === 'text' ? colors.accentText : colors.text;
  return (
    <Pressable
      onPress={onPress}
      disabled={disabled}
      accessibilityRole="button"
      android_ripple={{ color: primary ? 'rgba(255,255,255,0.18)' : colors.ripple }}
      style={({ pressed }) => [
        {
          minHeight: 52, paddingVertical: 8, borderRadius: radii.input, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, overflow: 'hidden',
          backgroundColor: primary ? (pressed ? colors.accentHover : colors.accent) : variant === 'text' ? 'transparent' : colors.surface,
          borderWidth: primary || variant === 'text' ? 0 : 1, borderColor: colors.border,
          opacity: disabled ? 0.45 : 1, transform: [{ scale: pressed ? 0.98 : 1 }],
        },
        style,
      ]}
    >
      {Icon ? <Icon size={19} color={variant === 'secondary' ? colors.accentText : fg} /> : null}
      <AppText style={{ fontFamily: fonts.semibold, fontSize: 15.5 }} color={fg}>{title}</AppText>
    </Pressable>
  );
}

/* ---------------- FAB ---------------- */
export function Fab({ icon: Icon, onPress, label, style, round, small }: { icon: LucideIcon; onPress?: () => void; label: string; style?: StyleProp<ViewStyle>; round?: boolean; small?: boolean }) {
  const sz = small ? 46 : 58;
  // `style` goes on the wrapper, never on PressableScale's inner view: Android only delivers touches inside a
  // view's bounds.
  return (
    <View style={style} pointerEvents="box-none">
      <PressableScale
        onPress={onPress}
        scaleTo={0.9}
        accessibilityLabel={label}
        accessibilityRole="button"
        style={{
          width: sz, height: sz, borderRadius: round ? sz / 2 : small ? 15 : 18,
          backgroundColor: small ? colors.raised : colors.accent,
          borderWidth: small ? 1 : 0, borderColor: colors.border,
          alignItems: 'center', justifyContent: 'center',
          shadowColor: colors.accent, shadowOpacity: small ? 0 : 0.6, shadowRadius: 14, shadowOffset: { width: 0, height: 8 }, elevation: small ? 2 : 8,
        }}
      >
        {/* the small FAB is a raised (white in Light) tile: its icon takes the text colour, not white */}
        <Icon size={small ? 19 : 24} color={small ? colors.text : colors.white} />
      </PressableScale>
    </View>
  );
}

/* ---------------- Lists ---------------- */
const rowStyle: ViewStyle = { flexDirection: 'row', alignItems: 'center', gap: 14, paddingHorizontal: 16, paddingVertical: 13 };

export function Card({ children, style }: { children: React.ReactNode; style?: StyleProp<ViewStyle> }) {
  const items = React.Children.toArray(children).filter(Boolean);
  return (
    <View style={[{ marginHorizontal: 16, backgroundColor: colors.surface, borderRadius: radii.card, borderWidth: 1, borderColor: colors.border, overflow: 'hidden' }, style]}>
      {items.map((c, i) => (
        <View key={i} style={i > 0 ? { borderTopWidth: 1, borderTopColor: colors.border } : undefined}>{c}</View>
      ))}
    </View>
  );
}

export function SectionLabel({ children, icon }: { children: string; icon?: React.ReactNode }) {
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 20, paddingTop: 20, paddingBottom: 8 }}>
      {icon}
      <AppText variant="overline" color={colors.textSecondary}>{children}</AppText>
    </View>
  );
}

export interface RowProps {
  icon?: LucideIcon;
  iconColor?: string;
  iconBg?: string;
  leading?: React.ReactNode;
  title: string;
  subtitle?: string;
  right?: React.ReactNode;
  onPress?: () => void;
  danger?: boolean;
  wrap?: boolean;
  /** the screen open beside this list (two-pane Settings) */
  selected?: boolean;
}
export function Row({ icon: Icon, iconColor = colors.text, iconBg = colors.iconTile, leading, title, subtitle, right, onPress, danger, wrap, selected }: RowProps) {
  return (
    <Pressable onPress={onPress} disabled={!onPress} accessibilityRole={onPress ? 'button' : undefined} accessibilityState={selected ? { selected } : undefined}
      style={({ pressed }) => [rowStyle, selected && { backgroundColor: colors.raised }, pressed && { backgroundColor: colors.pressed }]}>
      {leading ?? (Icon ? (
        <View style={{ width: 40, height: 40, borderRadius: 12, backgroundColor: danger ? rgba(colors.danger, 0.12) : iconBg, alignItems: 'center', justifyContent: 'center' }}>
          <Icon size={20} color={danger ? colors.danger : iconColor} />
        </View>
      ) : null)}
      <View style={{ flex: 1, minWidth: 0 }}>
        <AppText style={{ fontFamily: fonts.medium, fontSize: 15 }} color={danger ? colors.danger : colors.text}>{title}</AppText>
        {subtitle ? <AppText variant="caption" color={colors.textSecondary} numberOfLines={wrap ? undefined : 1} style={{ marginTop: 2 }}>{subtitle}</AppText> : null}
      </View>
      {right}
    </Pressable>
  );
}

/* ---------------- Toast-free inline value ---------------- */
export function ValueText({ children }: { children: string }) {
  return <AppText variant="caption" color={colors.textSecondary} style={{ fontSize: 13 }}>{children}</AppText>;
}
