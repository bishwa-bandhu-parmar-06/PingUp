import type { Metadata } from 'next';
import Link from 'next/link';
import { Icon, PlayGlyph, type IconName } from '@/components/Icons';
import { LogoMark } from '@/components/Logo';
import { SITE } from '@/lib/site';

export const metadata: Metadata = {
  alternates: { canonical: '/' },
};

const FEATURES: { icon: IconName; title: string; body: string }[] = [
  {
    icon: 'lock',
    title: 'End-to-end encrypted messaging',
    body: 'One-to-one and group chats, photos, voice notes and documents are encrypted on your phone. We can’t read them, and we delete our encrypted copy once it’s delivered.',
  },
  {
    icon: 'video',
    title: 'Voice & video calls',
    body: 'Crisp one-to-one and group calls with full-screen incoming call alerts. Turn on Silence unknown callers to keep strangers quiet.',
  },
  {
    icon: 'zap',
    title: 'Offline-first speed',
    body: 'Your chats live on your phone, so PingUp opens instantly and works without a signal. Messages you send offline go out the moment you reconnect.',
  },
  {
    icon: 'timer',
    title: 'Disappearing messages',
    body: 'Set any chat to clear new messages after 24 hours, 7 days or 90 days, or set a default timer for every new chat.',
  },
  {
    icon: 'keypad',
    title: '4-digit PIN App Lock',
    body: 'Lock PingUp behind your own PIN on an on-screen keypad. Repeated wrong guesses lock the keypad for longer each time.',
  },
  {
    icon: 'chatLock',
    title: 'Chat Lock',
    body: 'Hide your most private conversations behind a lock. Their notifications are masked, so nothing leaks onto your lock screen.',
  },
  {
    icon: 'eye',
    title: 'Granular privacy controls',
    body: 'Choose who sees your Last seen & online, Profile photo, About and Status, and who can add you to groups.',
  },
];

const PROMISES = [
  'No ads and no selling of your data',
  'Messages are end-to-end encrypted by default',
  'Signed in on one phone at a time',
  'Delete your account any time, in the app or on this site',
];

export default function HomePage() {
  return (
    <>
      {/* Hero */}
      <section className="relative overflow-hidden">
        <div className="hero-glow pointer-events-none absolute inset-0" aria-hidden />
        <div className="relative mx-auto grid max-w-6xl items-center gap-14 px-5 pb-20 pt-14 sm:px-8 md:pt-20 lg:grid-cols-[1.1fr_0.9fr] lg:pb-28">
          <div>
            <p className="inline-flex items-center gap-2 rounded-full border border-line bg-surface/60 px-3 py-1 text-xs font-semibold text-ink-2">
              <Icon name="shield" className="size-3.5 text-accent-text" />
              Privacy-first · End-to-end encrypted
            </p>
            <h1 className="mt-6 font-display text-4xl font-extrabold leading-[1.08] tracking-tight text-balance sm:text-5xl lg:text-6xl">
              {SITE.tagline}
            </h1>
            <p className="mt-6 max-w-xl text-lg leading-relaxed text-ink-2 text-pretty">
              PingUp is a fast, private chat and video calling app for Android. Chat, call and share with end-to-end encryption,
              and decide exactly who sees what. We can’t read your messages or the files you send.
            </p>
            <div id="download" className="mt-9 flex scroll-mt-24 flex-col gap-3 sm:flex-row sm:items-center">
              <span
                aria-disabled="true"
                className="inline-flex cursor-not-allowed items-center gap-3 rounded-2xl border border-line-strong bg-surface px-5 py-3 text-left"
              >
                <PlayGlyph className="size-7 text-accent-text" />
                <span className="leading-tight">
                  <span className="block text-[11px] font-semibold uppercase tracking-wider text-ink-3">Coming soon</span>
                  <span className="block font-semibold text-ink">Download on Google Play</span>
                </span>
              </span>
              <Link
                href="#features"
                className="inline-flex items-center justify-center gap-2 rounded-2xl px-5 py-3 font-semibold text-ink-2 transition-colors hover:text-ink"
              >
                See features <Icon name="arrow" className="size-4" />
              </Link>
            </div>
            <p className="mt-4 text-sm text-ink-3">Android only, for people aged 18 and over.</p>
          </div>

          <ChatPreview />
        </div>
      </section>

      {/* Features */}
      <section id="features" className="scroll-mt-20 border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8 lg:py-24">
          <div className="max-w-2xl">
            <p className="text-sm font-semibold uppercase tracking-wider text-accent-text">Features</p>
            <h2 className="mt-3 font-display text-3xl font-bold tracking-tight sm:text-4xl">Everything a messenger needs, nothing it shouldn’t know</h2>
            <p className="mt-4 text-lg text-ink-2">Built privacy-first from the ground up, with the features you use every day.</p>
          </div>
          <ul className="mt-12 grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
            {FEATURES.map((f, i) => (
              <li
                key={f.title}
                className={`rounded-2xl border border-line bg-surface p-6 transition-colors hover:border-line-strong ${i === 0 ? 'lg:col-span-2' : ''}`}
              >
                <span className="inline-flex size-11 items-center justify-center rounded-xl bg-accent-tint text-accent-text">
                  <Icon name={f.icon} className="size-5" />
                </span>
                <h3 className="mt-5 font-display text-lg font-bold">{f.title}</h3>
                <p className="mt-2 leading-relaxed text-ink-2">{f.body}</p>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Privacy promise */}
      <section className="border-t border-line bg-surface/40">
        <div className="mx-auto grid max-w-6xl gap-10 px-5 py-20 sm:px-8 lg:grid-cols-2 lg:items-center">
          <div>
            <h2 className="font-display text-3xl font-bold tracking-tight sm:text-4xl">Your conversations aren’t our business model</h2>
            <p className="mt-4 text-lg leading-relaxed text-ink-2">
              PingUp is built for India’s Digital Personal Data Protection Act, 2023 and the IT Rules, 2021. We collect only
              what it takes to run the service, and we say exactly what that is.
            </p>
            <div className="mt-8 flex flex-wrap gap-3">
              <Link href="/privacy-policy" className="inline-flex items-center gap-2 rounded-full bg-accent px-5 py-2.5 font-semibold text-on-accent hover:bg-accent-hover">
                Read the Privacy Policy
              </Link>
              <Link href="/terms" className="inline-flex items-center gap-2 rounded-full border border-line-strong px-5 py-2.5 font-semibold text-ink hover:bg-raised">
                Terms of Service
              </Link>
            </div>
          </div>
          <ul className="grid gap-3">
            {PROMISES.map((p) => (
              <li key={p} className="flex items-start gap-3 rounded-xl border border-line bg-bg p-4">
                <span className="mt-0.5 inline-flex size-6 shrink-0 items-center justify-center rounded-full bg-accent-tint text-accent-text">
                  <Icon name="check" className="size-3.5" />
                </span>
                <span className="text-ink">{p}</span>
              </li>
            ))}
          </ul>
        </div>
      </section>

      {/* Final CTA */}
      <section className="border-t border-line">
        <div className="mx-auto max-w-6xl px-5 py-20 sm:px-8">
          <div className="brand-gradient relative overflow-hidden rounded-3xl px-6 py-14 text-center sm:px-12">
            <LogoMark className="mx-auto size-16 drop-shadow-lg" />
            <h2 className="mt-6 font-display text-3xl font-extrabold tracking-tight text-white sm:text-4xl">PingUp is coming to Google Play</h2>
            <p className="mx-auto mt-4 max-w-xl text-lg text-white/80">Private messaging, voice and video calls, ready for Android.</p>
            <Link
              href="/support"
              className="mt-8 inline-flex items-center gap-2 rounded-full bg-white px-6 py-3 font-semibold text-[#5C162B] transition-opacity hover:opacity-90"
            >
              Questions? Contact us <Icon name="arrow" className="size-4" />
            </Link>
          </div>
        </div>
      </section>
    </>
  );
}

/** A small, static illustration of a PingUp chat (decorative). */
function ChatPreview() {
  return (
    <div aria-hidden className="relative mx-auto w-full max-w-sm">
      <div className="rounded-[2.2rem] border border-line-strong bg-surface p-3 shadow-2xl shadow-black/30">
        <div className="overflow-hidden rounded-[1.7rem] border border-line bg-bg">
          <div className="flex items-center gap-3 border-b border-line px-4 py-3">
            <span className="inline-flex size-9 items-center justify-center rounded-full bg-[#22D3EE]/20 font-semibold text-[#22D3EE]">M</span>
            <div className="flex-1">
              <p className="text-sm font-semibold text-ink">Meera</p>
              <p className="text-xs text-success">online</p>
            </div>
            <Icon name="phone" className="size-4 text-ink-2" />
            <Icon name="video" className="size-[18px] text-ink-2" />
          </div>
          <div className="space-y-3 px-4 py-5 text-[14px] leading-snug">
            <p className="mx-auto w-fit rounded-full bg-raised px-3 py-1 text-[11px] text-ink-3">
              <Icon name="lock" className="mr-1 inline size-3 align-[-2px]" />
              Messages are end-to-end encrypted
            </p>
            <div className="max-w-[80%] rounded-2xl rounded-tl-md bg-raised px-3.5 py-2.5 text-ink">Are we still on for tonight?</div>
            <div className="ml-auto max-w-[80%] rounded-2xl rounded-tr-md bg-[#5C162B] px-3.5 py-2.5 text-white">
              Yes! 7 pm. I’ll call when I leave
              <span className="ml-2 text-[11px] text-[#38BDF8]">✓✓</span>
            </div>
            <div className="max-w-[80%] rounded-2xl rounded-tl-md bg-raised px-3.5 py-2.5 text-ink">Perfect, see you then</div>
            <p className="mx-auto w-fit rounded-full bg-raised px-3 py-1 text-[11px] text-ink-3">
              <Icon name="timer" className="mr-1 inline size-3 align-[-2px]" />
              Disappearing messages: 24 hours
            </p>
          </div>
          <div className="flex items-center gap-2 border-t border-line px-3 py-3">
            <div className="flex-1 rounded-full bg-raised px-4 py-2 text-sm text-ink-3">Message</div>
            <span className="inline-flex size-9 items-center justify-center rounded-full bg-accent text-white">
              <Icon name="arrow" className="size-4" />
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
