import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import type { ReactNode } from 'react';
import Link from 'next/link';
import { Icon } from '@/components/Icons';
import { LegalContent } from '@/components/LegalContent';
import { SupportForm } from '@/components/SupportForm';
import { LEGAL_DOCS } from '@/content/legalDocs.generated';
import { CONTACT, LEGAL_DRAFT } from '@/lib/site';

export const metadata: Metadata = pageMetadata(
  '/support',
  'Support & Grievance Redressal',
  'Get help with PingUp, read the FAQ, report abuse, or contact our Grievance Officer under the IT Rules 2021 and the DPDP Act 2023.',
);

const FAQ: { q: string; a: ReactNode }[] = [
  {
    q: 'Can PingUp read my messages?',
    a: 'No. Messages, photos, voice notes and documents are end-to-end encrypted on your phone. Our server only relays the encrypted copy, and deletes it once it has been delivered.',
  },
  {
    q: 'What happens if I send a message while I’m offline?',
    a: 'PingUp keeps it on your phone with a clock icon and sends it automatically as soon as you’re back online. It’s never sent twice.',
  },
  {
    q: 'Can I use PingUp on two phones?',
    a: 'Your account is signed in on one phone at a time. Signing in on a new phone signs the old one out.',
  },
  {
    q: 'How do I report someone or block them?',
    a: 'Long-press a message and choose Report, or open a contact’s or group’s info and tap Report or Block. A report shares only the messages you choose with our team.',
  },
  {
    q: 'How do disappearing messages work?',
    a: 'In a chat, turn on disappearing messages and pick 24 hours, 7 days or 90 days. New messages in that chat then clear after that time. Messages sent before you turned it on aren’t affected.',
  },
  {
    q: 'How do I delete my account?',
    a: (
      <>
        In the app: Settings › Account › Delete my account. Or use the{' '}
        <Link href="/delete-account" className="text-accent-text underline underline-offset-2">
          account deletion page
        </Link>{' '}
        on this site, no app needed.
      </>
    ),
  },
  {
    q: 'Who can use PingUp?',
    a: 'PingUp is for people aged 18 and over. It’s available for Android and is coming soon to Google Play.',
  },
  {
    q: 'How do I exercise my rights under the DPDP Act?',
    a: 'To access, correct or erase your data, or to withdraw consent, use the settings in the app or contact our Grievance Officer below. We respond within the timelines in our Privacy Policy.',
  },
];

export default function SupportPage() {
  const grievance = LEGAL_DOCS.grievance;
  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-12 sm:px-8 md:pt-16">
      <header className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wider text-accent-text">Support</p>
        <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight sm:text-4xl lg:text-5xl">How can we help?</h1>
        <p className="mt-5 text-lg leading-relaxed text-ink-2">
          Find a quick answer below, write to us, or raise a formal grievance with our Grievance Officer.
        </p>
      </header>

      {/* Contact cards */}
      <div className="mt-12 grid gap-4 md:grid-cols-3">
        <ContactCard icon="mail" title="Support email">
          {CONTACT.supportEmail ? (
            <a className="font-medium text-accent-text underline-offset-2 hover:underline" href={`mailto:${CONTACT.supportEmail}`}>
              {CONTACT.supportEmail}
            </a>
          ) : (
            <span className="text-ink-3">Published at launch</span>
          )}
        </ContactCard>
        <ContactCard icon="shield" title="Report abuse in the app">
          Long-press a message › <strong className="text-ink">Report</strong>, or open a contact or group › Report.
        </ContactCard>
        <ContactCard icon="trash" title="Delete your account">
          <Link href="/delete-account" className="font-medium text-accent-text underline-offset-2 hover:underline">
            Delete your account and data
          </Link>
        </ContactCard>
      </div>

      {/* FAQ */}
      <section id="faq" aria-labelledby="faq-h" className="mt-20 scroll-mt-24">
        <h2 id="faq-h" className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Frequently asked questions
        </h2>
        <div className="mt-8 divide-y divide-line overflow-hidden rounded-2xl border border-line bg-surface">
          {FAQ.map((f) => (
            <details key={f.q} className="group">
              <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 font-semibold text-ink marker:hidden sm:px-6 [&::-webkit-details-marker]:hidden">
                {f.q}
                <svg viewBox="0 0 24 24" className="size-5 shrink-0 text-ink-3 transition-transform group-open:rotate-45" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
                  <path d="M12 5v14M5 12h14" />
                </svg>
              </summary>
              <div className="px-5 pb-5 leading-relaxed text-ink-2 sm:px-6">{f.a}</div>
            </details>
          ))}
        </div>
      </section>

      {/* Contact form */}
      <section id="contact" aria-labelledby="contact-h" className="mt-20 scroll-mt-24">
        <h2 id="contact-h" className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
          Write to us
        </h2>
        <p className="mt-3 max-w-2xl text-ink-2">
          Questions, bugs and feedback go to support. Grievances and data-protection requests go straight to the Grievance
          Officer.
        </p>
        <div className="mt-8 max-w-3xl">
          <SupportForm supportEmail={CONTACT.supportEmail} grievanceEmail={CONTACT.grievanceEmail} />
        </div>
      </section>

      {/* Grievance Officer */}
      <section id="grievance" aria-labelledby="grievance-h" className="mt-20 scroll-mt-24">
        <div className="grid gap-10 lg:grid-cols-[20rem_minmax(0,1fr)]">
          <div>
            <h2 id="grievance-h" className="font-display text-2xl font-bold tracking-tight sm:text-3xl">
              Grievance Officer
            </h2>
            <dl className="mt-6 space-y-4 rounded-2xl border border-line bg-surface p-6 text-sm">
              <Row label="Name">{CONTACT.grievanceName ?? <Pending />}</Row>
              <Row label="Designation">{CONTACT.grievanceDesignation}</Row>
              <Row label="Email">
                {CONTACT.grievanceEmail ? (
                  <a className="text-accent-text underline-offset-2 hover:underline" href={`mailto:${CONTACT.grievanceEmail}`}>
                    {CONTACT.grievanceEmail}
                  </a>
                ) : (
                  <Pending />
                )}
              </Row>
              {CONTACT.grievancePhone && <Row label="Phone">{CONTACT.grievancePhone}</Row>}
              <Row label="Hours">{CONTACT.grievanceHours}</Row>
              {CONTACT.address && <Row label="Address">{CONTACT.address}</Row>}
            </dl>
            {LEGAL_DRAFT && <p className="mt-3 text-xs text-ink-3">Details marked “published at launch” are being finalised.</p>}
          </div>
          <article className="min-w-0 max-w-3xl">
            <LegalContent blocks={grievance.blocks} />
          </article>
        </div>
      </section>
    </div>
  );
}

function ContactCard({ icon, title, children }: { icon: 'mail' | 'shield' | 'trash'; title: string; children: ReactNode }) {
  return (
    <div className="rounded-2xl border border-line bg-surface p-6">
      <span className="inline-flex size-10 items-center justify-center rounded-xl bg-accent-tint text-accent-text">
        <Icon name={icon} className="size-5" />
      </span>
      <h2 className="mt-4 font-semibold text-ink">{title}</h2>
      <div className="mt-1.5 text-sm leading-relaxed text-ink-2">{children}</div>
    </div>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div>
      <dt className="text-xs font-semibold uppercase tracking-wider text-ink-3">{label}</dt>
      <dd className="mt-1 text-ink">{children}</dd>
    </div>
  );
}

const Pending = () => <span className="text-ink-3">Published at launch</span>;
