import type { Metadata } from 'next';
import { Suspense } from 'react';
import { InvitePage } from '@/components/InvitePage';

const TITLE = 'You’re invited to a PingUp call';

export const metadata: Metadata = { title: TITLE, robots: { index: false, follow: false }, alternates: { canonical: null } };

export default function Page({ params }: PageProps<'/l/[code]'>) {
  return (
    <Suspense>
      {params.then(({ code }) => (
        <InvitePage kind="l" title={TITLE} body="Open the link in the app to see who’s calling, then join." code={/^[\w-]{4,64}$/.test(code) ? code : null} />
      ))}
    </Suspense>
  );
}
