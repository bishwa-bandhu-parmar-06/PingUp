/** Voice note → transcript on this phone (Android's on-device recognizer). The audio is never uploaded. */
import { useSyncExternalStore } from 'react';
import { requestRecordingPermissionsAsync } from 'expo-audio';
import { withSystemUi } from '@/lib/appLock';
import type { Message } from '@/data/types';
import { getLocale, translate } from '@/i18n/core';
import { LOCALE_INFO, languageOf, type Locale } from '@/i18n/locales';
import { getMediaStore } from '@/lib/storage/expo';
import { errorCode, languageNative, type SpeechStatus } from './native';
import { speechProblem, speechTagFor, type SpeechProblem } from './languageCore';

export type TranscribeJob = { state: 'running'; lang: string } | { state: 'error'; problem: SpeechProblem; lang: string };

const jobs = new Map<string, TranscribeJob>();
let version = 0;
const subs = new Set<() => void>();
const emit = () => { version += 1; subs.forEach((f) => f()); };
const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };

export const transcribeJobs = {
  get: (id: string) => jobs.get(id),
  clear(id: string) { if (jobs.delete(id)) emit(); },
};
export function useTranscribeJob(id: string) {
  useSyncExternalStore(subscribe, () => version);
  return jobs.get(id);
}

/** This build has the recognizer bridge; Android 13+ can feed it a file. */
export const canTranscribe = () => !!languageNative;

/** Default language for a voice note: the app language (English → en-IN). */
export const defaultSpeechTag = () => speechTagFor(getLocale());

/** Language name for a recognizer tag, in the app language. */
export function speechLanguageName(tag: string): string {
  const l = languageOf(tag);
  return l in LOCALE_INFO ? translate(`features.lang_${l}`) : tag;
}

/** The phone's copy of the voice note's file. */
export function voiceFileOf(m: Message): string | undefined {
  if (!m.media) return undefined;
  return m.media.localUri || getMediaStore()?.localUri({ id: m.server ? m.id : undefined, clientId: m.clientId, url: m.media.url });
}

export async function speechStatus(tag: string): Promise<SpeechStatus> {
  if (!languageNative) return { onDevice: false };
  try { return await languageNative.speechStatus(tag); } catch { return { onDevice: true, unknown: true }; }
}

/** Starts (or retries) a transcription; the result is saved on the message through `save`. */
export async function transcribe(m: Message, tag: string, save: (t: NonNullable<Message['transcript']>) => void): Promise<SpeechProblem | null> {
  const fail = (problem: SpeechProblem) => { jobs.set(m.id, { state: 'error', problem, lang: tag }); emit(); return problem; };
  if (!languageNative) return fail('tooOld');
  if (jobs.get(m.id)?.state === 'running') return null;
  const uri = voiceFileOf(m);
  if (!uri) return fail('noFile');
  // the recognizer service checks the microphone permission even though it only reads the file
  const perm = await withSystemUi(() => requestRecordingPermissionsAsync()).catch(() => null);
  if (!perm?.granted) return fail('permission');
  jobs.set(m.id, { state: 'running', lang: tag });
  emit();
  try {
    const text = await languageNative.transcribe(uri, tag, Math.max(1, m.durationSec ?? 60) * 1000);
    jobs.delete(m.id);
    emit();
    save({ text: text.trim(), lang: tag, at: Date.now() });
    return null;
  } catch (e) {
    return fail(speechProblem(errorCode(e)));
  }
}

/** Ask the recognizer to download a language pack; the phone's voice settings if it can't. */
export async function getSpeechPack(tag: string): Promise<'ready' | 'started' | 'settings'> {
  const r = await languageNative?.downloadSpeechLanguage(tag).catch(() => 'failed' as const);
  if (r === 'ready') return 'ready';
  if (r === 'started' || r === 'scheduled') return 'started';
  languageNative?.openSpeechSettings();
  return 'settings';
}

export const openSpeechSettings = () => languageNative?.openSpeechSettings() ?? false;
export const isLocale = (l: string): l is Locale => l in LOCALE_INFO;
