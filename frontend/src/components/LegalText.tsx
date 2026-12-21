import React from 'react';
import { Linking, View } from 'react-native';
import { AppText } from '@/components/AppText';
import { nav } from '@/lib/nav';
import type { LegalBlock, LegalSpan } from '@/lib/legalTypes';
import { colors, fonts } from '@/theme';

const open = (href: string) => {
  if (/^(https?:|mailto:)/.test(href)) void Linking.openURL(href).catch(() => {});
};

/** Inline spans inside one <AppText>: bold, code and tappable links (http(s) / mailto only). */
function Spans({ spans }: { spans: LegalSpan[] }) {
  return (
    <>
      {spans.map((s, i) => {
        if (s.t === 'b') return <AppText key={i} style={{ fontFamily: fonts.semibold }}>{s.s}</AppText>;
        if (s.t === 'code') return <AppText key={i} style={{ fontFamily: fonts.medium, color: colors.textSecondary }}>{s.s}</AppText>;
        if (s.t === 'link' && s.href) {
          return (
            <AppText key={i} color={colors.accentText} style={{ textDecorationLine: 'underline' }} onPress={() => open(s.href!)} accessibilityRole="link">
              {s.s}
            </AppText>
          );
        }
        return <React.Fragment key={i}>{s.s}</React.Fragment>;
      })}
    </>
  );
}

const plain = (spans: LegalSpan[]) => spans.map((s) => s.s).join('');

/**
 * Renders a legal document generated from /legal/*.md (see legal/build.mjs). Tables become one small
 * card per row ("Header: value" lines) so they stay readable on a phone.
 */
export function LegalText({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <View style={{ gap: 12 }}>
      {blocks.map((b, i) => {
        switch (b.type) {
          case 'h1':
          case 'h2':
            return <AppText key={i} variant="title" accessibilityRole="header" style={{ marginTop: 14 }}><Spans spans={b.text} /></AppText>;
          case 'h3':
            return <AppText key={i} variant="bodyStrong" accessibilityRole="header" style={{ marginTop: 6 }}><Spans spans={b.text} /></AppText>;
          case 'p':
            return <AppText key={i} style={{ lineHeight: 22 }}><Spans spans={b.text} /></AppText>;
          case 'quote':
            return (
              <View key={i} style={{ borderLeftWidth: 3, borderLeftColor: colors.accentText, backgroundColor: colors.surface, borderRadius: 10, padding: 12 }}>
                <AppText variant="caption" color={colors.textSecondary} style={{ lineHeight: 18 }}><Spans spans={b.text} /></AppText>
              </View>
            );
          case 'hr':
            return <View key={i} style={{ height: 1, backgroundColor: colors.border, marginVertical: 6 }} />;
          case 'ul':
          case 'ol':
            return (
              <View key={i} style={{ gap: 8 }}>
                {b.items.map((it, k) => (
                  <View key={k} style={{ flexDirection: 'row', gap: 10 }}>
                    <AppText color={colors.textSecondary} style={{ width: 18, textAlign: 'right' }}>{b.type === 'ol' ? `${k + 1}.` : '•'}</AppText>
                    <AppText style={{ flex: 1, lineHeight: 22 }}><Spans spans={it} /></AppText>
                  </View>
                ))}
              </View>
            );
          case 'table':
            return (
              <View key={i} style={{ gap: 8 }}>
                {b.rows.map((row, r) => (
                  <View key={r} style={{ backgroundColor: colors.surface, borderWidth: 1, borderColor: colors.border, borderRadius: 14, padding: 12, gap: 6 }}>
                    <AppText variant="bodyStrong"><Spans spans={row[0] ?? []} /></AppText>
                    {row.slice(1).map((cell, c) =>
                      plain(cell).trim() ? (
                        <AppText key={c} variant="caption" style={{ lineHeight: 18 }}>
                          <AppText variant="caption" color={colors.textSecondary}>{plain(b.head[c + 1] ?? [])}: </AppText>
                          <Spans spans={cell} />
                        </AppText>
                      ) : null,
                    )}
                  </View>
                ))}
              </View>
            );
          default:
            return null;
        }
      })}
    </View>
  );
}

/** A tappable "Privacy Policy" / "Terms" link inside a sentence (opens the in-app copy). */
export function DocLink({ doc, children }: { doc: string; children: string }) {
  return (
    <AppText
      style={{ fontSize: 13.5, fontFamily: fonts.semibold, textDecorationLine: 'underline' }}
      color={colors.accentText}
      accessibilityRole="link"
      onPress={() => nav.push({ pathname: '/legal', params: { doc } })}
    >
      {children}
    </AppText>
  );
}
