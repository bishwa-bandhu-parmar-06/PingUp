import type { LegalBlock, LegalSpan } from '@/content/legalTypes';

/** Map links that point at the API's own legal pages to this site's routes. */
const SITE_ROUTES: Record<string, string> = {
  privacy: '/privacy-policy',
  terms: '/terms',
  'community-guidelines': '/community-guidelines',
  grievance: '/support',
  'account-deletion': '/delete-account',
};

function localHref(href: string): string {
  const m = href.match(/\/legal\/([a-z-]+)\/?$/);
  if (m && SITE_ROUTES[m[1]]) return SITE_ROUTES[m[1]];
  if (/\/account\/delete\/?$/.test(href)) return '/delete-account';
  return href;
}

function Spans({ spans }: { spans: LegalSpan[] }) {
  return (
    <>
      {spans.map((s, i) => {
        if (s.t === 'b') return <strong key={i}>{s.s}</strong>;
        if (s.t === 'code') return <code key={i}>{s.s}</code>;
        if (s.t === 'link' && s.href) {
          const href = localHref(s.href);
          const external = /^https?:/.test(href);
          return (
            <a key={i} href={href} {...(external ? { rel: 'noopener noreferrer', target: '_blank' } : {})}>
              {s.s}
            </a>
          );
        }
        return <span key={i}>{s.s}</span>;
      })}
    </>
  );
}

const plain = (spans: LegalSpan[]) => spans.map((s) => s.s).join('');

/** Anchor id for a heading, e.g. "8. Your rights" → "your-rights". */
export const headingId = (spans: LegalSpan[]) =>
  plain(spans)
    .toLowerCase()
    .replace(/^\d+(\.\d+)*\.?\s*/, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '');

/** Table of contents entries: the document's ## headings. */
export function legalToc(blocks: LegalBlock[]) {
  return blocks.flatMap((b) => (b.type === 'h2' ? [{ id: headingId(b.text), label: plain(b.text) }] : []));
}

/**
 * Blocks shown on the site: drops reviewer notes ("> DRAFT …" / "> Internal …", which `build.mjs --release`
 * also strips) and the "Effective date" line the page header already shows.
 */
export function publicBlocks(blocks: LegalBlock[]) {
  return blocks.filter((b) => {
    if (b.type === 'quote') return !/^(DRAFT|Internal)\b/.test(plain(b.text));
    if (b.type === 'p') return !/^Effective date:/i.test(plain(b.text));
    return true;
  });
}

/** Renders the blocks generated from legal/*.md by legal/build.mjs. */
export function LegalContent({ blocks }: { blocks: LegalBlock[] }) {
  return (
    <div className="legal">
      {publicBlocks(blocks).map((b, i) => {
        switch (b.type) {
          case 'h1':
          case 'h2':
            return (
              <h2 key={i} id={headingId(b.text)}>
                <Spans spans={b.text} />
              </h2>
            );
          case 'h3':
            return (
              <h3 key={i}>
                <Spans spans={b.text} />
              </h3>
            );
          case 'p':
            return (
              <p key={i}>
                <Spans spans={b.text} />
              </p>
            );
          case 'quote':
            return (
              <blockquote key={i}>
                <Spans spans={b.text} />
              </blockquote>
            );
          case 'hr':
            return <hr key={i} />;
          case 'ul':
          case 'ol': {
            const List = b.type;
            return (
              <List key={i}>
                {b.items.map((item, k) => (
                  <li key={k}>
                    <Spans spans={item} />
                  </li>
                ))}
              </List>
            );
          }
          case 'table':
            return (
              <div key={i} className="table-wrap">
                <table>
                  <thead>
                    <tr>
                      {b.head.map((c, k) => (
                        <th key={k} scope="col">
                          <Spans spans={c} />
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {b.rows.map((r, k) => (
                      <tr key={k}>
                        {r.map((c, j) => (
                          <td key={j}>
                            <Spans spans={c} />
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            );
          default:
            return null;
        }
      })}
    </div>
  );
}
