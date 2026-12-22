import Link from 'next/link';
import { CONTACT, LEGAL_LINKS, SITE } from '@/lib/site';
import { Wordmark } from './Logo';

export function SiteFooter() {
  return (
    <footer className="mt-auto border-t border-line bg-surface/40">
      <div className="mx-auto grid max-w-6xl gap-10 px-5 py-12 sm:px-8 md:grid-cols-[1.4fr_1fr_1fr]">
        <div>
          <Wordmark />
          <p className="mt-4 max-w-sm text-sm leading-relaxed text-ink-2">{SITE.description}</p>
          <p className="mt-4 text-xs text-ink-3">For people aged 18 and over. Made in India.</p>
        </div>
        <nav aria-label="Legal">
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-3">Legal</h2>
          <ul className="mt-4 space-y-2.5">
            {LEGAL_LINKS.map((l) => (
              <li key={l.href}>
                <Link href={l.href} className="text-sm text-ink-2 transition-colors hover:text-ink">
                  {l.label}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
        <div>
          <h2 className="text-xs font-semibold uppercase tracking-wider text-ink-3">Contact</h2>
          <ul className="mt-4 space-y-2.5 text-sm text-ink-2">
            {CONTACT.supportEmail && (
              <li>
                <a className="hover:text-ink" href={`mailto:${CONTACT.supportEmail}`}>
                  {CONTACT.supportEmail}
                </a>
              </li>
            )}
            <li>
              <Link className="hover:text-ink" href="/support#grievance">
                Grievance Officer
              </Link>
            </li>
            <li>
              <Link className="hover:text-ink" href="/support#faq">
                FAQ
              </Link>
            </li>
          </ul>
        </div>
      </div>
      <div className="border-t border-line">
        <div className="mx-auto flex max-w-6xl flex-col gap-2 px-5 py-6 text-xs text-ink-3 sm:flex-row sm:items-center sm:justify-between sm:px-8">
          <p>
            © 2026 {CONTACT.company ?? 'PingUp'}. All rights reserved.
          </p>
          <p>DPDP Act 2023 &amp; IT Rules 2021 ready · End-to-end encrypted</p>
        </div>
      </div>
    </footer>
  );
}
