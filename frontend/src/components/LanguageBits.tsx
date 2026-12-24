/** Voice-note transcripts and message translations (both made on this phone), and the chat actions behind them. */
import React, { useState } from 'react';
import { ActivityIndicator, Pressable, View } from 'react-native';
import { ChevronDown, ChevronUp, Languages } from 'lucide-react-native';
import type { Message } from '@/data/types';
import { getLocale, t } from '@/i18n';
import type { Locale } from '@/i18n/locales';
import { currentNetwork } from '@/lib/dataSettings';
import { isTranslatable, MODEL_MB, transcribeChoices, type SpeechProblem } from '@/lib/language/languageCore';
import { languagePrefs, useLanguagePrefs } from '@/lib/language/prefs';
import {
  canTranscribe, defaultSpeechTag, getSpeechPack, openSpeechSettings, speechLanguageName, speechStatus, transcribe, transcribeJobs, useTranscribeJob,
} from '@/lib/language/transcribe';
import { canTranslate, downloadModels, languageName, prepare, runTranslation, translations, useTranslation } from '@/lib/language/translate';
import { fonts } from '@/theme';
import { AppText } from './AppText';
import { ChoiceDialog, RadioDialog, type MenuItem } from './Sheets';

/* ---------------- under the bubble ---------------- */

/** The transcript under a voice note: collapsible; "Transcribing…" while it runs. */
export function VoiceTranscript({ m, ink }: { m: Message; ink: string }) {
  const job = useTranscribeJob(m.id);
  const [open, setOpen] = useState(true);
  if (job?.state === 'running') {
    return (
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8, paddingTop: 6 }}>
        <ActivityIndicator size="small" color={ink} />
        <AppText variant="caption" color={ink}>{t('features.transcribing')}</AppText>
      </View>
    );
  }
  if (!m.transcript) return null;
  const empty = !m.transcript.text;
  const Chevron = open ? ChevronUp : ChevronDown;
  return (
    <View style={{ paddingTop: 6, maxWidth: 280 }}>
      <Pressable
        onPress={() => setOpen((v) => !v)}
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        accessibilityLabel={open ? t('features.hideTranscript') : t('features.showTranscript')}
        hitSlop={6}
        style={{ flexDirection: 'row', alignItems: 'center', gap: 4 }}
      >
        <AppText variant="caption" color={ink} style={{ fontFamily: fonts.semibold }}>{t('features.transcript')}</AppText>
        <Chevron size={14} color={ink} />
      </Pressable>
      {open ? (
        <AppText selectable color={ink} style={{ fontSize: 14, lineHeight: 20, marginTop: 2, fontStyle: empty ? 'italic' : 'normal' }}>
          {empty ? t('features.noSpeech') : m.transcript.text}
        </AppText>
      ) : null}
    </View>
  );
}

/** A translated text message's body: the translation, then "Translated from Hindi · Show original". */
export function TranslatedBody({ m, ink, children, textStyle }: { m: Message; ink: string; children: React.ReactNode; textStyle?: { fontSize: number; lineHeight: number } }) {
  const tr = useTranslation(m.id);
  if (!tr) return <>{children}</>;
  if (tr.state === 'running') {
    return (
      <View>
        {children}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, paddingTop: 4 }}>
          <ActivityIndicator size="small" color={ink} />
          <AppText variant="caption" color={ink}>{t('features.translating')}</AppText>
        </View>
      </View>
    );
  }
  if (tr.state !== 'done') return <>{children}</>;
  return (
    <View style={{ flexShrink: 1 }}>
      {tr.showOriginal ? children : <AppText selectable variant="message" color={ink} style={textStyle ?? { fontSize: 15, lineHeight: 21 }}>{tr.text}</AppText>}
      <Pressable onPress={() => translations.toggleOriginal(m.id)} accessibilityRole="button" hitSlop={6} style={{ flexDirection: 'row', alignItems: 'center', gap: 4, paddingTop: 4 }}>
        <Languages size={12} color={ink} />
        <AppText variant="caption" color={ink} style={{ opacity: 0.85 }}>
          {t('features.translatedFrom', { lang: languageName(tr.from) })} · <AppText variant="caption" color={ink} style={{ fontFamily: fonts.semibold }}>
            {tr.showOriginal ? t('features.showTranslation') : t('features.showOriginal')}
          </AppText>
        </AppText>
      </Pressable>
    </View>
  );
}

/* ---------------- chat actions ---------------- */

type Dialog =
  | { kind: 'pickLang'; m: Message; options: { key: string; label: string }[]; value: string }
  | { kind: 'speechFix'; m: Message; tag: string; problem: SpeechProblem }
  | { kind: 'model'; m: Message; from: string; to: string; missing: string[] }
  | { kind: 'info'; title: string; message: string };

/** "Transcribe", "Transcribe in…" and "Translate" for the selected message, with their dialogs. */
export function useLanguageActions(toast: (text: string) => void, setTranscript: (chatId: string, id: string, tr: Message['transcript']) => void) {
  const prefs = useLanguagePrefs();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const close = () => setDialog(null);

  const runTranscribe = async (m: Message, tag: string) => {
    const problem = await transcribe(m, tag, (tr) => setTranscript(m.chatId, m.id, tr));
    if (!problem) return;
    if (problem === 'needPack' || problem === 'unsupported' || problem === 'noOnDevice') {
      setDialog({ kind: 'speechFix', m, tag, problem });
    } else {
      transcribeJobs.clear(m.id);
      toast(t(`features.speech_${problem}`));
    }
  };

  const pickLanguage = async (m: Message) => {
    const status = await speechStatus(defaultSpeechTag());
    const choices = transcribeChoices(getLocale() as Locale, status);
    if (!choices.length) return setDialog({ kind: 'speechFix', m, tag: defaultSpeechTag(), problem: 'noOnDevice' });
    const options = choices.map((c) => ({
      key: c.tag,
      label: c.state === 'installed' ? speechLanguageName(c.tag)
        : t(c.state === 'pending' ? 'features.langPending' : c.state === 'downloadable' ? 'features.langDownload' : 'features.langMaybe', { lang: speechLanguageName(c.tag) }),
    }));
    setDialog({ kind: 'pickLang', m, options, value: m.transcript?.lang ?? choices[0].tag });
  };

  const startTranslate = async (m: Message) => {
    const plan = await prepare(m.text ?? '');
    switch (plan.kind) {
      case 'ready': {
        const r = await runTranslation(m.id, m.text ?? '', plan.from, plan.to);
        if (r !== 'ok') toast(t('features.translateFailed'));
        return;
      }
      case 'download':
        return setDialog({ kind: 'model', m, from: plan.from, to: plan.to, missing: plan.missing });
      case 'same':
        return toast(t('features.alreadyInLang', { lang: languageName(plan.from) }));
      case 'romanized':
        return setDialog({ kind: 'info', title: t('features.cantTranslate'), message: t('features.romanized', { lang: languageName(plan.from) }) });
      case 'unsupported':
        return setDialog({ kind: 'info', title: t('features.cantTranslate'), message: t('features.unsupportedLang', { lang: languageName(plan.from) }) });
      default:
        return toast(t('features.unknownLang'));
    }
  };

  const downloadAndTranslate = async (m: Message, from: string, to: string, missing: string[], wifiOnly: boolean) => {
    close();
    toast(wifiOnly && currentNetwork() !== 'wifi' ? t('features.downloadWaitWifi') : t('features.downloading'));
    if (!(await downloadModels(missing, wifiOnly))) return toast(t('features.downloadFailed'));
    const r = await runTranslation(m.id, m.text ?? '', from, to);
    if (r !== 'ok') toast(t('features.translateFailed'));
  };

  /** Menu items for one selected message (empty when none apply). */
  function menuItems(one: Message | undefined, end: () => void): MenuItem[] {
    if (!one || one.deleted) return [];
    const items: MenuItem[] = [];
    if (one.kind === 'voice' && prefs.voiceTranscripts && canTranscribe()) {
      items.push({ label: one.transcript ? t('features.transcribeAgain') : t('features.transcribe'), onPress: () => { end(); void runTranscribe(one, one.transcript?.lang ?? defaultSpeechTag()); } });
      items.push({ label: t('features.transcribeIn'), onPress: () => { end(); void pickLanguage(one); } });
      if (one.transcript) items.push({ label: t('features.removeTranscript'), onPress: () => { end(); setTranscript(one.chatId, one.id, undefined); } });
    }
    if (one.kind === 'text' && canTranslate() && isTranslatable(one.text)) {
      const done = translations.get(one.id);
      items.push(done?.state === 'done'
        ? { label: t('features.showOriginal'), onPress: () => { end(); translations.clear(one.id); } }
        : { label: t('features.translate'), onPress: () => { end(); void startTranslate(one); } });
    }
    return items;
  }

  const fixTitle = (d: Extract<Dialog, { kind: 'speechFix' }>) => (d.problem === 'needPack' ? t('features.packTitle', { lang: speechLanguageName(d.tag) }) : t('features.speechUnavailableTitle'));
  const fixMessage = (d: Extract<Dialog, { kind: 'speechFix' }>) =>
    d.problem === 'needPack' ? t('features.packBody') : d.problem === 'unsupported' ? t('features.speechUnsupported', { lang: speechLanguageName(d.tag) }) : t('features.speechNoOnDevice');

  const overlays = (
    <>
      <RadioDialog
        visible={dialog?.kind === 'pickLang'}
        title={t('features.transcribeIn')}
        options={dialog?.kind === 'pickLang' ? dialog.options : []}
        value={dialog?.kind === 'pickLang' ? dialog.value : ''}
        onCancel={close}
        onOk={(tag) => { const m = dialog?.kind === 'pickLang' ? dialog.m : null; close(); if (m) void runTranscribe(m, tag); }}
      />
      <ChoiceDialog
        visible={dialog?.kind === 'speechFix'}
        title={dialog?.kind === 'speechFix' ? fixTitle(dialog) : ''}
        message={dialog?.kind === 'speechFix' ? fixMessage(dialog) : undefined}
        onCancel={() => { if (dialog?.kind === 'speechFix') transcribeJobs.clear(dialog.m.id); close(); }}
        choices={dialog?.kind === 'speechFix' ? [
          ...(dialog.problem === 'needPack' ? [{ label: t('common.download'), onPress: () => {
            const d = dialog;
            transcribeJobs.clear(d.m.id);
            close();
            void getSpeechPack(d.tag).then((r) => toast(t(r === 'ready' ? 'features.packReady' : r === 'started' ? 'features.packStarted' : 'features.packSettings')));
          } }] : []),
          { label: t('features.voiceSettings'), onPress: () => { transcribeJobs.clear(dialog.m.id); close(); openSpeechSettings(); } },
          { label: t('common.cancel'), onPress: () => { transcribeJobs.clear(dialog.m.id); close(); } },
        ] : []}
      />
      <ChoiceDialog
        visible={dialog?.kind === 'model'}
        title={dialog?.kind === 'model' ? t('features.modelTitle', { langs: dialog.missing.map(languageName).join(', ') }) : ''}
        message={dialog?.kind === 'model' ? t('features.modelBody', { mb: MODEL_MB * dialog.missing.length }) : undefined}
        onCancel={close}
        choices={dialog?.kind === 'model' ? [
          { label: currentNetwork() === 'wifi' ? t('common.download') : t('features.downloadWifi'), onPress: () => void downloadAndTranslate(dialog.m, dialog.from, dialog.to, dialog.missing, true) },
          ...(currentNetwork() === 'wifi' ? [] : [{ label: t('features.downloadNow'), onPress: () => void downloadAndTranslate(dialog.m, dialog.from, dialog.to, dialog.missing, false) }]),
          { label: t('common.cancel'), onPress: close },
        ] : []}
      />
      <ChoiceDialog
        visible={dialog?.kind === 'info'}
        title={dialog?.kind === 'info' ? dialog.title : ''}
        message={dialog?.kind === 'info' ? dialog.message : undefined}
        onCancel={close}
        choices={[{ label: t('common.ok'), onPress: close }]}
      />
    </>
  );
  return { menuItems, overlays };
}

export const setVoiceTranscripts = (on: boolean) => languagePrefs.set({ voiceTranscripts: on });
