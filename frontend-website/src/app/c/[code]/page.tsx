import type { Metadata } from 'next';
import { Suspense } from 'react';
import { InvitePage } from '@/components/InvitePage';

const TITLE = 'You’re invited to a PingUp community';

export const metadata: Metadata = { title: TITLE, robots: { index: false, follow: false }, alternates: { canonical: null } };

export default function Page({ params }: PageProps<'/c/[code]'>) {
  return (
    <Suspense>
      {params.then(({ code }) => (
        <InvitePage kind="c" title={TITLE} body="Open the invite in the app to see the community and choose whether to join." code={/^[\w-]{4,64}$/.test(code) ? code : null} />
      ))}
    </Suspense>
  );
}
