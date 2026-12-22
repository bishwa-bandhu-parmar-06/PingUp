import type { ReactNode } from 'react';
import type { LegalDoc } from '@/content/legalTypes';
import { LEGAL_EFFECTIVE_DATE, LEGAL_VERSION } from '@/content/legalDocs.generated';
import { LEGAL_DRAFT } from '@/lib/site';
import { LegalContent, legalToc } from './LegalContent';

/** Page shell for a document generated from legal/*.md: title, dates, contents, body. */
export function LegalPage({ doc, eyebrow, intro, children }: { doc: LegalDoc; eyebrow: string; intro?: ReactNode; children?: ReactNode }) {
  const toc = legalToc(doc.blocks);
  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-12 sm:px-8 md:pt-16">
      <header className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wider text-accent-text">{eyebrow}</p>
        <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight sm:text-4xl lg:text-5xl">{doc.title}</h1>
        <p className="mt-4 text-sm text-ink-3">
          Effective {LEGAL_EFFECTIVE_DATE} · Version {LEGAL_VERSION}
        </p>
        {intro && <div className="mt-5 text-lg leading-relaxed text-ink-2">{intro}</div>}
        {LEGAL_DRAFT && (
          <p role="note" className="mt-6 rounded-xl border border-line bg-raised px-4 py-3 text-sm text-ink-2">
            <strong className="text-ink">Draft.</strong> Company and contact details in square brackets will be filled in
            before PingUp launches on Google Play.
          </p>
        )}
      </header>

      <div className="mt-12 grid gap-12 lg:grid-cols-[15rem_minmax(0,1fr)]">
        {toc.length > 2 && (
          <nav aria-label="On this page" className="hidden lg:block">
            <div className="sticky top-24">
              <p className="text-xs font-semibold uppercase tracking-wider text-ink-3">On this page</p>
              <ol className="mt-4 space-y-2 border-l border-line">
                {toc.map((t) => (
                  <li key={t.id}>
                    <a href={`#${t.id}`} className="-ml-px block border-l border-transparent pl-4 text-sm text-ink-2 transition-colors hover:border-accent-text hover:text-ink">
                      {t.label}
                    </a>
                  </li>
                ))}
              </ol>
            </div>
          </nav>
        )}
        <article className="min-w-0 max-w-3xl lg:col-start-2">
          {children}
          <LegalContent blocks={doc.blocks} />
        </article>
      </div>
    </div>
  );
}
