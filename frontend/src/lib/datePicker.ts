import { NativeModules, TurboModuleRegistry } from 'react-native';

type Picker = typeof import('@react-native-community/datetimepicker');
let picker: Picker | null | undefined;

/**
 * Android's own date / time picker — only when this build has it. An app built before the package
 * was added would crash just by importing it, so it's loaded lazily and callers fall back to an
 * in-app picker when this returns false.
 */
export function openNativePicker(opts: { value: Date; mode: 'date' | 'time'; minimumDate?: Date; onPick: (d: Date) => void }): boolean {
  if (picker === undefined) {
    try {
      const native = TurboModuleRegistry.get('RNCDatePicker') ?? (NativeModules as Record<string, unknown>).RNCDatePicker;
      // eslint-disable-next-line @typescript-eslint/no-require-imports
      picker = native ? (require('@react-native-community/datetimepicker') as Picker) : null;
    } catch {
      picker = null;
    }
  }
  if (!picker) return false;
  picker.DateTimePickerAndroid.open({
    value: opts.value, mode: opts.mode, is24Hour: false, minimumDate: opts.minimumDate,
    onChange: (e, d) => { if (e.type === 'set' && d) opts.onPick(d); },
  });
  return true;
}

/** In-app fallback choices: the next 60 days, or every 15 minutes of the day. */
export function dateChoices(from: number, days = 60): Date[] {
  const d0 = new Date(from);
  d0.setHours(0, 0, 0, 0);
  return Array.from({ length: days }, (_, i) => new Date(d0.getFullYear(), d0.getMonth(), d0.getDate() + i));
}
export function timeChoices(): { h: number; m: number }[] {
  return Array.from({ length: 96 }, (_, i) => ({ h: Math.floor(i / 4), m: (i % 4) * 15 }));
}
