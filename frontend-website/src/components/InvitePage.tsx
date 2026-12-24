import Link from 'next/link';
import { LogoMark } from './Logo';

interface Props {
  title: string;
  body: string;
  /** the last part of the link; null = not a valid link */
  code: string | null;
  /** g = group invite, l = call link, u = profile */
  kind: 'g' | 'c' | 'l' | 'u';
}

/** Where a shared PingUp link lands: opens it in the app, or says how to get the app. */
export function InvitePage({ title, body, code, kind }: Props) {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-5 pb-24 pt-16 text-center sm:px-8 md:pt-24">
      <LogoMark className="size-16" />
      <h1 className="mt-6 font-display text-3xl font-extrabold tracking-tight">{code ? title : 'This link doesn’t work'}</h1>
      <p className="mt-4 text-lg leading-relaxed text-ink-2">
        {code ? body : 'It may be incomplete. Ask the person who sent it to share it again.'}
      </p>
      {code && (
        <a
          href={`pingup://${kind}/${code}`}
          className="mt-8 inline-flex w-full items-center justify-center rounded-xl bg-accent px-5 py-3.5 font-semibold text-on-accent transition-colors hover:bg-accent-hover"
        >
          Open in PingUp
        </a>
      )}
      <p className="mt-8 text-ink-2">Don’t have PingUp? It’s coming soon to Google Play, for Android phones.</p>
      <Link href="/" className="mt-3 font-semibold text-accent-text underline underline-offset-4">
        See what PingUp is
      </Link>
    </div>
  );
}
