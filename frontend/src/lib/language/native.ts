/** The PingUpLanguage native module (modules/pingup-language); absent in older builds, so every caller checks. */
import { requireOptionalNativeModule } from 'expo';

export interface SpeechStatus {
  onDevice: boolean;
  /** Android 12 or older: the recognizer can't take an audio file */
  tooOld?: boolean;
  /** the service couldn't say which languages it has */
  unknown?: boolean;
  installed?: string[];
  pending?: string[];
  supported?: string[];
}

interface LanguageModule {
  sdk: number;
  getAppLanguage(): string;
  setAppLanguage(tag: string): Promise<boolean>;
  getSystemLanguages(): string[];
  applyOrientation(): Promise<boolean>;
  speechStatus(lang: string): Promise<SpeechStatus>;
  downloadSpeechLanguage(lang: string): Promise<'ready' | 'scheduled' | 'started' | 'failed' | 'unavailable'>;
  transcribe(uri: string, lang: string, durationMs: number): Promise<string>;
  cancelTranscribe(): Promise<void>;
  openSpeechSettings(): boolean;
  translationLanguages(): string[];
  identifyLanguage(text: string): Promise<string>;
  downloadedTranslationModels(): Promise<string[]>;
  downloadTranslationModel(lang: string, wifiOnly: boolean): Promise<boolean>;
  deleteTranslationModel(lang: string): Promise<boolean>;
  translate(text: string, from: string, to: string): Promise<string>;
}

export const languageNative = requireOptionalNativeModule<LanguageModule>('PingUpLanguage');

/** A native rejection's code ("ERR_MODEL_MISSING"…). */
export const errorCode = (e: unknown) => (e && typeof e === 'object' && 'code' in e ? String((e as { code: unknown }).code) : '');
