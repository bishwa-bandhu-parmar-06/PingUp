import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Clock } from 'lucide-react-native';
import { AppText } from '@/components/AppText';
import { BottomSheet } from '@/components/Sheets';
import { openNativePicker } from '@/lib/datePicker';
import { clampSchedule, defaultScheduleTime, scheduleProblem, scheduleWhen, SCHEDULE_MAX_MS } from '@/lib/statusSchedule';
import { clockTime, fmtDate, t } from '@/i18n';
import { nowMs } from '@/lib/time';
import { colors, fonts } from '@/theme';

function Chip({ label, on, onPress }: { label: string; on: boolean; onPress: () => void }) {
  return (
    <Pressable onPress={onPress} accessibilityRole="radio" accessibilityState={{ checked: on }} accessibilityLabel={label}
      style={({ pressed }) => ({ minHeight: 40, paddingHorizontal: 14, borderRadius: 20, justifyContent: 'center', backgroundColor: on ? colors.accent : pressed ? colors.border : colors.raised })}>
      <AppText color={on ? colors.white : colors.text} style={{ fontFamily: on ? fonts.semibold : fonts.medium, fontSize: 14 }}>{label}</AppText>
    </Pressable>
  );
}

/** Pick when a status goes up: a day (today … 7 days on) and a time; null clears it (post now). */
export function ScheduleSheet({ visible, value, onDone, onClose, canClear = true }: { visible: boolean; value: number | null; onDone: (at: number | null) => void; onClose: () => void; canClear?: boolean }) {
  const [draft, setDraft] = useState(() => value ?? defaultScheduleTime(nowMs()));
  const [timeList, setTimeList] = useState(false);
  // each opening starts from the current value
  const [openedFor, setOpenedFor] = useState<{ visible: boolean; value: number | null }>({ visible, value });
  if (openedFor.visible !== visible || openedFor.value !== value) {
    setOpenedFor({ visible, value });
    if (visible) { setDraft(value ?? defaultScheduleTime(nowMs())); setTimeList(false); }
  }

  const now = nowMs();
  const days = (() => {
    const d0 = new Date(now);
    d0.setHours(0, 0, 0, 0);
    return Array.from({ length: 8 }, (_, i) => new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i).getTime());
  })();
  const day = new Date(draft);
  day.setHours(0, 0, 0, 0);
  const dayStart = day.getTime();
  const pickDay = (d: number) => {
    const t = new Date(draft);
    const n = new Date(d);
    n.setHours(t.getHours(), t.getMinutes(), 0, 0);
    setDraft(clampSchedule(n.getTime(), nowMs()));
  };
  const pickTime = (h: number, m: number) => {
    const n = new Date(draft);
    n.setHours(h, m, 0, 0);
    setDraft(n.getTime());
  };
  const openTime = () => {
    const ok = openNativePicker({ value: new Date(draft), mode: 'time', onPick: (d) => pickTime(d.getHours(), d.getMinutes()) });
    if (!ok) setTimeList(true);
  };
  // fallback: every 15 minutes of the chosen day that's still allowed
  const slots = Array.from({ length: 96 }, (_, i) => {
    const d = new Date(dayStart);
    d.setHours(Math.floor(i / 4), (i % 4) * 15, 0, 0);
    return d.getTime();
  }).filter((t) => !scheduleProblem(t, now));
  const problem = scheduleProblem(draft, now);
  const dayLabel = (d: number, i: number) => (i === 0 ? t('common.today') : i === 1 ? t('common.tomorrow') : fmtDate(d, { weekday: 'short', day: 'numeric' }));

  return (
    <BottomSheet visible={visible} onClose={onClose} title={t('status.scheduleStatus')}>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 20, paddingBottom: 12 }}>
        <Clock size={22} color={colors.accentText} />
        <AppText style={{ fontFamily: fonts.semibold, fontSize: 18 }} accessibilityLiveRegion="polite">{scheduleWhen(draft, now)}</AppText>
      </View>
      <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 20 }} accessibilityRole="radiogroup">
        {days.filter((d) => d - now <= SCHEDULE_MAX_MS).map((d, i) => <Chip key={d} label={dayLabel(d, i)} on={d === day.getTime()} onPress={() => pickDay(d)} />)}
      </ScrollView>
      <Pressable onPress={openTime} accessibilityRole="button" accessibilityLabel={t('status.timeA11y', { time: clockTime(draft) })}
        style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', marginHorizontal: 20, marginTop: 14, paddingHorizontal: 16, minHeight: 52, borderRadius: 14, backgroundColor: pressed ? colors.border : colors.raised })}>
        <AppText style={{ fontSize: 15.5 }}>{t('status.time')}</AppText>
        <AppText color={colors.accentText} style={{ fontFamily: fonts.semibold, fontSize: 15.5 }}>{clockTime(draft)}</AppText>
      </Pressable>
      {timeList ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: 8, paddingHorizontal: 20, paddingTop: 12 }}>
          {slots.map((t) => <Chip key={t} label={clockTime(t)} on={t === draft} onPress={() => setDraft(t)} />)}
        </ScrollView>
      ) : null}
      {problem ? <AppText color={colors.danger} style={{ paddingHorizontal: 20, paddingTop: 10, fontSize: 14 }}>{problem}</AppText> : (
        <AppText color={colors.textSecondary} style={{ paddingHorizontal: 20, paddingTop: 10, fontSize: 13.5 }}>
          {t('status.scheduleNote')}
        </AppText>
      )}
      <View style={{ flexDirection: 'row', gap: 12, paddingHorizontal: 20, paddingTop: 16 }}>
        {value && canClear ? (
          <Pressable onPress={() => onDone(null)} accessibilityRole="button" accessibilityLabel={t('status.dontSchedule')}
            style={({ pressed }) => ({ flex: 1, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: pressed ? colors.raised : 'transparent' })}>
            <AppText style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{t('status.postNow')}</AppText>
          </Pressable>
        ) : null}
        <Pressable onPress={() => !problem && onDone(draft)} disabled={!!problem} accessibilityRole="button" accessibilityLabel={t('status.setSchedule')} accessibilityState={{ disabled: !!problem }}
          style={({ pressed }) => ({ flex: 1, height: 50, borderRadius: 25, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? colors.accentTint : colors.accent, opacity: problem ? 0.5 : 1 })}>
          <AppText color={colors.white} style={{ fontFamily: fonts.semibold, fontSize: 15 }}>{value ? t('common.save') : t('status.schedule')}</AppText>
        </Pressable>
      </View>
    </BottomSheet>
  );
}
