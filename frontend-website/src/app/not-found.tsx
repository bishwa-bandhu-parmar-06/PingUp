import type { Metadata } from 'next';
import Link from 'next/link';

export const metadata: Metadata = { title: 'Page not found' };

export default function NotFound() {
  return (
    <div className="mx-auto flex max-w-lg flex-col items-center px-5 pb-24 pt-16 text-center sm:px-8 md:pt-24">
      <h1 className="font-display text-3xl font-extrabold tracking-tight">Page not found</h1>
      <p className="mt-4 text-lg text-ink-2">This page doesn’t exist or has moved.</p>
      <div className="mt-8 flex flex-wrap justify-center gap-3">
        <Link href="/" className="rounded-xl bg-accent px-5 py-3 font-semibold text-on-accent hover:bg-accent-hover">Go to the home page</Link>
        <Link href="/support" className="rounded-xl border border-line-strong px-5 py-3 font-semibold hover:bg-raised">Contact support</Link>
      </div>
    </div>
  );
}
