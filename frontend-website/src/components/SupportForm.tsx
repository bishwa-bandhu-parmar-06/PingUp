'use client';

import { useState, type FormEvent } from 'react';

const TOPICS = [
  { id: 'help', label: 'Help using PingUp' },
  { id: 'bug', label: 'Report a bug' },
  { id: 'account', label: 'Account or sign-in' },
  { id: 'privacy', label: 'Privacy or my data (DPDP request)' },
  { id: 'grievance', label: 'Grievance or abuse complaint' },
  { id: 'feedback', label: 'Feedback or suggestion' },
] as const;
type TopicId = (typeof TOPICS)[number]['id'];

interface Props {
  supportEmail: string | null;
  grievanceEmail: string | null;
}

/**
 * Support / grievance form. The PingUp API has no public contact endpoint yet, so the message is handed to
 * the visitor's email app, pre-filled and addressed to the right inbox (grievances and data requests go to
 * the Grievance Officer). Nothing is stored or sent by this site.
 */
export function SupportForm({ supportEmail, grievanceEmail }: Props) {
  const [topic, setTopic] = useState<TopicId>('help');
  const [opened, setOpened] = useState(false);

  const toGrievance = topic === 'grievance' || topic === 'privacy';
  const to = (toGrievance ? grievanceEmail : supportEmail) ?? supportEmail ?? grievanceEmail;

  function submit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!to) return;
    const f = new FormData(e.currentTarget);
    const name = String(f.get('name') ?? '').trim();
    const email = String(f.get('email') ?? '').trim();
    const message = String(f.get('message') ?? '').trim();
    const label = TOPICS.find((t) => t.id === topic)?.label ?? 'Support';
    const body = `${message}\n\n—\nName: ${name}\nReply to: ${email}\nTopic: ${label}`;
    window.location.href = `mailto:${to}?subject=${encodeURIComponent(`PingUp: ${label}`)}&body=${encodeURIComponent(body)}`;
    setOpened(true);
  }

  const field =
    'w-full rounded-xl border border-line-strong bg-bg px-4 py-3 text-base text-ink placeholder:text-ink-3 focus:border-accent-text focus:outline-none';

  return (
    <form onSubmit={submit} className="rounded-2xl border border-line bg-surface p-6 sm:p-8">
      <div className="grid gap-5 sm:grid-cols-2">
        <div>
          <label htmlFor="s-name" className="mb-2 block font-semibold">
            Your name
          </label>
          <input id="s-name" name="name" required maxLength={80} autoComplete="name" className={field} />
        </div>
        <div>
          <label htmlFor="s-email" className="mb-2 block font-semibold">
            Email for our reply
          </label>
          <input id="s-email" name="email" type="email" required maxLength={254} autoComplete="email" className={field} />
        </div>
      </div>
      <div className="mt-5">
        <label htmlFor="s-topic" className="mb-2 block font-semibold">
          Topic
        </label>
        <select id="s-topic" name="topic" value={topic} onChange={(e) => setTopic(e.target.value as TopicId)} className={field}>
          {TOPICS.map((t) => (
            <option key={t.id} value={t.id}>
              {t.label}
            </option>
          ))}
        </select>
      </div>
      <div className="mt-5">
        <label htmlFor="s-message" className="mb-2 block font-semibold">
          Message
        </label>
        <textarea
          id="s-message"
          name="message"
          required
          rows={6}
          maxLength={3000}
          placeholder="Tell us what happened. Please don’t include passwords or one-time codes."
          className={`${field} resize-y`}
        />
      </div>
      {to ? (
        <>
          <button
            type="submit"
            className="mt-6 inline-flex w-full items-center justify-center rounded-xl bg-accent px-5 py-3.5 font-semibold text-on-accent transition-colors hover:bg-accent-hover sm:w-auto"
          >
            Continue in your email app
          </button>
          <p className="mt-3 text-sm text-ink-3" role={opened ? 'status' : undefined}>
            {opened
              ? `Your email app should have opened with the message to ${to}. If it didn’t, email ${to} directly.`
              : `This opens your email app with the message addressed to ${to}${toGrievance ? ' (Grievance Officer)' : ''}.`}
          </p>
        </>
      ) : (
        <p role="status" className="mt-6 rounded-xl border border-line bg-raised p-4 text-sm text-ink-2">
          Our support email hasn’t been published yet. Until it is, you can report a problem from inside the app:
          long-press a message and choose <strong className="text-ink">Report</strong>, or open a contact’s or group’s
          info and tap <strong className="text-ink">Report</strong>.
        </p>
      )}
    </form>
  );
}
