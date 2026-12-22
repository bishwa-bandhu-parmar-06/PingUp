#!/usr/bin/env node
/**
 * Builds the user-facing legal documents from the Markdown in this folder — one source of truth:
 *   - frontend/src/lib/legalDocs.generated.ts  (shown in the app: Settings › Legal, signup links)
 *   - backend/src/web/legalDocs.generated.ts   (served publicly at <api>/legal/<slug> for Play Console)
 *   - frontend-website/src/content/legalDocs.generated.ts  (the public website on Vercel)
 *
 *   node legal/build.mjs              development: placeholders allowed, DRAFT notes kept
 *   node legal/build.mjs --release    refuses while legal.config.json still has [placeholders];
 *                                     strips the "DRAFT — …" review notes
 *   --only=website                    writes just one target (frontend, backend or website)
 *
 * Supported Markdown: # / ## / ### headings, paragraphs, - and 1. lists, > quotes, | tables |, ---,
 * **bold**, `code`, [links](https://…) and bare https:// URLs / email addresses (auto-linked).
 * No dependencies, so it runs with plain `node`.
 */
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const release = process.argv.includes('--release');

const DOCS = [
  { id: 'privacy', slug: 'privacy', file: 'PRIVACY_POLICY.md' },
  { id: 'terms', slug: 'terms', file: 'TERMS_OF_SERVICE.md' },
  { id: 'guidelines', slug: 'community-guidelines', file: 'COMMUNITY_GUIDELINES.md' },
  { id: 'grievance', slug: 'grievance', file: 'GRIEVANCE_REDRESSAL.md' },
  { id: 'deletion', slug: 'account-deletion', file: 'ACCOUNT_DELETION.md' },
];

const config = JSON.parse(readFileSync(path.join(here, 'legal.config.json'), 'utf8'));
delete config._README;
const placeholders = Object.entries(config).filter(([, v]) => /\[[^\]]+\]/.test(String(v)));
if (placeholders.length) {
  const list = placeholders.map(([k]) => k).join(', ');
  if (release) {
    console.error(`legal/build.mjs --release: fill in legal.config.json first (${list})`);
    process.exit(1);
  }
  console.warn(`! placeholders still in legal.config.json: ${list}`);
}

const fill = (md, file) =>
  md.replace(/\{\{([A-Z_]+)\}\}/g, (_, k) => {
    if (!(k in config)) throw new Error(`${file}: unknown token {{${k}}}`);
    return String(config[k]);
  });

/* ---------------------------- Markdown → blocks ---------------------------- */
const URL_RE = /(https?:\/\/[^\s)<>]+[^\s)<>.,;:!?'"])|([A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)+)/g;

/** Inline spans: text, b (bold), code, link. */
function inline(src) {
  const out = [];
  const push = (t, s, href) => {
    if (!s) return;
    if (t === 'text') {
      // auto-link bare URLs and email addresses
      let last = 0;
      for (const m of s.matchAll(URL_RE)) {
        if (m.index > last) out.push({ t: 'text', s: s.slice(last, m.index) });
        out.push({ t: 'link', s: m[0], href: m[1] ? m[1] : `mailto:${m[2]}` });
        last = m.index + m[0].length;
      }
      if (last < s.length) out.push({ t: 'text', s: s.slice(last) });
      return;
    }
    out.push(href ? { t, s, href } : { t, s });
  };
  const re = /\*\*(.+?)\*\*|`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)/g;
  let last = 0;
  for (const m of src.matchAll(re)) {
    push('text', src.slice(last, m.index));
    if (m[1] !== undefined) push('b', m[1]);
    else if (m[2] !== undefined) push('code', m[2]);
    else if (/^(https?:|mailto:)/.test(m[4])) push('link', m[3], m[4]);
    else push('text', m[3]);
    last = m.index + m[0].length;
  }
  push('text', src.slice(last));
  return out;
}

function parse(md) {
  const lines = md.replace(/\r\n/g, '\n').split('\n');
  const blocks = [];
  let para = [];
  const flush = () => {
    if (para.length) blocks.push({ type: 'p', text: inline(para.join(' ')) });
    para = [];
  };
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const t = line.trim();
    if (!t) { flush(); continue; }
    let m;
    if ((m = t.match(/^(#{1,3})\s+(.*)$/))) { flush(); blocks.push({ type: `h${m[1].length}`, text: inline(m[2]) }); continue; }
    if (/^---+$/.test(t)) { flush(); blocks.push({ type: 'hr' }); continue; }
    if (t.startsWith('>')) {
      flush();
      const q = [];
      while (i < lines.length && lines[i].trim().startsWith('>')) q.push(lines[i++].trim().replace(/^>\s?/, ''));
      i--;
      blocks.push({ type: 'quote', text: inline(q.join(' ')) });
      continue;
    }
    if (t.startsWith('|')) {
      flush();
      const rows = [];
      while (i < lines.length && lines[i].trim().startsWith('|')) rows.push(lines[i++].trim());
      i--;
      const cells = (r) => r.replace(/^\||\|$/g, '').split('|').map((c) => inline(c.trim()));
      const body = rows.filter((r, k) => !(k === 1 && /^\|[\s:|-]+\|$/.test(r)));
      blocks.push({ type: 'table', head: cells(body[0]), rows: body.slice(1).map(cells) });
      continue;
    }
    const li = t.match(/^(-|\*|\d+\.)\s+(.*)$/);
    if (li) {
      flush();
      const ordered = /\d/.test(li[1]);
      const items = [];
      while (i < lines.length) {
        const x = lines[i].trim().match(/^(-|\*|\d+\.)\s+(.*)$/);
        if (!x || /\d/.test(x[1]) !== ordered) break;
        let item = x[2];
        // continuation lines (indented, not a new item)
        while (i + 1 < lines.length && /^\s{2,}\S/.test(lines[i + 1]) && !/^\s*(-|\*|\d+\.)\s/.test(lines[i + 1])) item += ` ${lines[++i].trim()}`;
        items.push(inline(item.replace(/^\[[ x]\]\s*/, '')));
        i++;
      }
      i--;
      blocks.push({ type: ordered ? 'ol' : 'ul', items });
      continue;
    }
    para.push(t);
  }
  flush();
  return blocks;
}

const plain = (spans) => spans.map((s) => s.s).join('');
const isDraftNote = (b) => b.type === 'quote' && /^(DRAFT|Internal)\b/.test(plain(b.text));

/* ------------------------------ blocks → HTML ------------------------------ */
const esc = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const spanHtml = (spans) =>
  spans
    .map((s) =>
      s.t === 'b' ? `<strong>${esc(s.s)}</strong>`
        : s.t === 'code' ? `<code>${esc(s.s)}</code>`
          : s.t === 'link' ? `<a href="${esc(s.href)}" rel="noopener">${esc(s.s)}</a>`
            : esc(s.s))
    .join('');
function html(blocks) {
  return blocks
    .map((b) => {
      switch (b.type) {
        case 'h1': case 'h2': case 'h3': return `<${b.type}>${spanHtml(b.text)}</${b.type}>`;
        case 'p': return `<p>${spanHtml(b.text)}</p>`;
        case 'quote': return `<blockquote>${spanHtml(b.text)}</blockquote>`;
        case 'hr': return '<hr>';
        case 'ul': case 'ol': return `<${b.type}>${b.items.map((i) => `<li>${spanHtml(i)}</li>`).join('')}</${b.type}>`;
        case 'table':
          return `<div class="t"><table><thead><tr>${b.head.map((c) => `<th>${spanHtml(c)}</th>`).join('')}</tr></thead><tbody>${b.rows
            .map((r) => `<tr>${r.map((c) => `<td>${spanHtml(c)}</td>`).join('')}</tr>`)
            .join('')}</tbody></table></div>`;
        default: return '';
      }
    })
    .join('\n');
}

/* --------------------------------- output --------------------------------- */
const built = DOCS.map((d) => {
  const md = fill(readFileSync(path.join(here, d.file), 'utf8'), d.file);
  let blocks = parse(md);
  if (release) blocks = blocks.filter((b) => !isDraftNote(b));
  const titleBlock = blocks.find((b) => b.type === 'h1');
  const title = titleBlock ? plain(titleBlock.text) : d.id;
  return { ...d, title, blocks: blocks.filter((b) => b !== titleBlock) };
});

const banner = (cmd) => `// GENERATED by legal/build.mjs from legal/*.md + legal/legal.config.json — do not edit by hand.\n// Re-run \`${cmd}\` after changing a document.\n`;
const contact = Object.fromEntries(
  ['COMPANY_NAME', 'COMPANY_ADDRESS', 'SUPPORT_EMAIL', 'GRIEVANCE_OFFICER_NAME', 'GRIEVANCE_OFFICER_DESIGNATION', 'GRIEVANCE_EMAIL', 'GRIEVANCE_PHONE', 'GRIEVANCE_HOURS', 'PUBLIC_BASE_URL'].map((k) => [k, String(config[k])]),
);

const fe = `${banner('node legal/build.mjs')}import type { LegalDoc, LegalDocId } from './legalTypes';

export const LEGAL_VERSION = ${JSON.stringify(config.TERMS_VERSION)};
export const LEGAL_EFFECTIVE_DATE = ${JSON.stringify(config.EFFECTIVE_DATE)};
export const LEGAL_MIN_AGE = ${Number(config.MIN_AGE)};
/** true while legal.config.json still has [placeholders] — the app shows a notice in development */
export const LEGAL_HAS_PLACEHOLDERS = ${placeholders.length > 0};
export const LEGAL_CONTACT = ${JSON.stringify(contact, null, 2)} as const;

export const LEGAL_DOCS: Record<LegalDocId, LegalDoc> = ${JSON.stringify(Object.fromEntries(built.map((d) => [d.id, { title: d.title, blocks: d.blocks }])))};
`;
const be = `${banner('node legal/build.mjs')}export const LEGAL_VERSION = ${JSON.stringify(config.TERMS_VERSION)};
export const LEGAL_PAGES: Record<string, { title: string; html: string }> = ${JSON.stringify(Object.fromEntries(built.map((d) => [d.slug, { title: d.title, html: html(d.blocks) }])), null, 2)};
`;

// the public website (frontend-website/, deployed on Vercel): same blocks as the app, self-contained types
const web = `${banner('node legal/build.mjs')}import type { LegalDoc, LegalDocId } from './legalTypes';

export const LEGAL_VERSION = ${JSON.stringify(config.TERMS_VERSION)};
export const LEGAL_EFFECTIVE_DATE = ${JSON.stringify(config.EFFECTIVE_DATE)};
export const LEGAL_MIN_AGE = ${Number(config.MIN_AGE)};
/** true while legal.config.json still has [placeholders]: the site shows a draft notice */
export const LEGAL_HAS_PLACEHOLDERS = ${placeholders.length > 0};
export const LEGAL_CONTACT = ${JSON.stringify(contact, null, 2)} as const;

export const LEGAL_DOCS: Record<LegalDocId, LegalDoc> = ${JSON.stringify(Object.fromEntries(built.map((d) => [d.id, { title: d.title, blocks: d.blocks }])))};
`;

// --only=website|frontend|backend writes just that target (default: all three)
const only = process.argv.find((a) => a.startsWith('--only='))?.slice(7);
const targets = [
  ['frontend', '../frontend/src/lib/legalDocs.generated.ts', fe],
  ['backend', '../backend/src/web/legalDocs.generated.ts', be],
  ['website', '../frontend-website/src/content/legalDocs.generated.ts', web],
].filter(([name]) => !only || name === only);
if (!targets.length) {
  console.error(`legal/build.mjs: unknown --only target "${only}" (frontend, backend or website)`);
  process.exit(1);
}
for (const [, file, src] of targets) writeFileSync(path.join(here, file), src);

console.log(`legal: built ${built.length} documents (${release ? 'release' : 'development'}) → ${targets.map(([, f]) => f.slice(3)).join(', ')}`);
