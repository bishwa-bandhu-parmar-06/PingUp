/** Message text → plain / @mention / link pieces (pure — unit tested). Links are tappable in the bubble (no
 *  previews are fetched: that would tell a third-party site who is chatting about it). */

export type TextPiece =
  | { type: 'text'; text: string }
  | { type: 'mention'; text: string }
  | { type: 'link'; text: string; href: string };

// http(s)://…, www.… and bare e-mail addresses; a mention is @ + a name-like word
const TOKEN = /(https?:\/\/[^\s<>"]+|www\.[^\s<>"]+\.[^\s<>"]+|[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}|@[A-Za-z0-9](?:[A-Za-z0-9._]{0,22}[A-Za-z0-9])?)/g;
/** punctuation that ends a sentence, not the link ("see https://x.com/a." → the dot stays text) */
const TRAILING = /[.,!?;:'"’”)\]}]+$/;

/** The address a link piece opens (www. gets https://, e-mails get mailto:); null when it isn't safe to open. */
export function linkHref(raw: string): string | null {
  if (/^https?:\/\//i.test(raw)) return raw;
  if (/^www\./i.test(raw)) return `https://${raw}`;
  if (/^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/.test(raw)) return `mailto:${raw}`;
  return null;
}

export function splitMessageText(text: string): TextPiece[] {
  const out: TextPiece[] = [];
  const push = (p: TextPiece) => {
    const prev = out.at(-1);
    if (p.type === 'text' && prev?.type === 'text') prev.text += p.text;
    else if (p.text) out.push(p);
  };
  let at = 0;
  for (const m of text.matchAll(TOKEN)) {
    const start = m.index ?? 0;
    let tok = m[0];
    // an e-mail match is tried before the mention, so "@name" inside "a@b.com" isn't a mention
    if (tok.startsWith('@') && start > 0 && /[A-Za-z0-9._%+-]/.test(text[start - 1])) continue;
    push({ type: 'text', text: text.slice(at, start) });
    if (tok.startsWith('@')) {
      push({ type: 'mention', text: tok });
    } else {
      const tail = tok.match(TRAILING)?.[0] ?? '';
      // keep a closing bracket that has its opening one inside the link (Wikipedia-style URLs)
      const keepParen = tail.startsWith(')') && tok.slice(0, -tail.length).includes('(');
      const cut = keepParen ? tail.slice(1) : tail;
      if (cut) tok = tok.slice(0, -cut.length);
      const href = linkHref(tok);
      push(href ? { type: 'link', text: tok, href } : { type: 'text', text: tok });
      if (cut) push({ type: 'text', text: cut });
    }
    at = start + m[0].length;
  }
  push({ type: 'text', text: text.slice(at) });
  return out;
}
