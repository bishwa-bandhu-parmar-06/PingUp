import type { Metadata } from 'next';
import { pageMetadata } from '@/lib/seo';
import { DeleteAccountForm } from '@/components/DeleteAccountForm';
import { Icon } from '@/components/Icons';
import { LegalContent } from '@/components/LegalContent';
import { LEGAL_DOCS } from '@/content/legalDocs.generated';
import { API_URL, CONTACT } from '@/lib/site';

export const metadata: Metadata = pageMetadata(
  '/delete-account',
  'Delete your account',
  'How to delete your PingUp account and data: in the app (Settings › Account › Delete my account) or on the web without the app. Deletion is immediate and permanent.',
);

const IN_APP_STEPS = [
  <>
    Open PingUp and go to <strong className="text-ink">Settings</strong> › <strong className="text-ink">Account</strong> ›{' '}
    <strong className="text-ink">Delete my account</strong>.
  </>,
  <>Confirm with your password, or with a 6-digit code we email you (for accounts created with Google).</>,
  <>
    Tap <strong className="text-ink">Delete my account</strong>. Deletion is immediate, and PingUp erases its data from your
    phone.
  </>,
];

export default function DeleteAccountPage() {
  const doc = LEGAL_DOCS.deletion;
  // the doc's own "Option 1 / Option 2" steps are shown as the cards above; keep its data details below
  const firstDetail = doc.blocks.findIndex((b) => b.type === 'h2' && b.text.some((s) => /deleted immediately/i.test(s.s)));
  const details = firstDetail >= 0 ? doc.blocks.slice(firstDetail) : doc.blocks;

  return (
    <div className="mx-auto max-w-6xl px-5 pb-24 pt-12 sm:px-8 md:pt-16">
      <header className="max-w-3xl">
        <p className="text-sm font-semibold uppercase tracking-wider text-accent-text">Account</p>
        <h1 className="mt-3 font-display text-3xl font-extrabold tracking-tight sm:text-4xl lg:text-5xl">Delete your PingUp account</h1>
        <p className="mt-5 text-lg leading-relaxed text-ink-2">
          You can delete your account and its data at any time, in the app or right here without installing anything.
          Deletion is immediate and permanent.
        </p>
      </header>

      <div className="mt-12 grid gap-6 lg:grid-cols-2">
        <section aria-labelledby="in-app" className="rounded-3xl border border-line bg-surface/60 p-6 sm:p-8">
          <span className="inline-flex size-11 items-center justify-center rounded-xl bg-accent-tint text-accent-text">
            <Icon name="phone" className="size-5" />
          </span>
          <h2 id="in-app" className="mt-5 font-display text-xl font-bold">
            Option 1: In the app
          </h2>
          <ol className="mt-5 space-y-4">
            {IN_APP_STEPS.map((s, i) => (
              <li key={i} className="flex gap-4">
                <span className="inline-flex size-7 shrink-0 items-center justify-center rounded-full bg-raised text-sm font-semibold text-ink">
                  {i + 1}
                </span>
                <span className="pt-0.5 leading-relaxed text-ink-2">{s}</span>
              </li>
            ))}
          </ol>
        </section>

        <section aria-labelledby="on-web" className="rounded-3xl border border-line bg-surface/60 p-6 sm:p-8">
          <span className="inline-flex size-11 items-center justify-center rounded-xl bg-accent-tint text-accent-text">
            <Icon name="trash" className="size-5" />
          </span>
          <h2 id="on-web" className="mt-5 font-display text-xl font-bold">
            Option 2: On the web, no app needed
          </h2>
          <p className="mt-2 text-ink-2">Enter your account’s email, then the 6-digit code we send to it.</p>
          <div className="mt-5">
            <DeleteAccountForm apiUrl={API_URL} fallbackEmail={CONTACT.grievanceEmail ?? CONTACT.supportEmail} />
          </div>
          <p className="mt-4 text-sm text-ink-3">
            Lost access to that email? Contact our{' '}
            <a className="text-accent-text underline underline-offset-2" href="/support#grievance">
              Grievance Officer
            </a>{' '}
            with your username and mobile number. We verify your identity before deleting anything.
          </p>
        </section>
      </div>

      <section aria-label="What happens to your data" className="mt-16 max-w-3xl">
        <LegalContent blocks={details} />
      </section>
    </div>
  );
}
