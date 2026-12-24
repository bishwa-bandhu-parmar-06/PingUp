import type { Metadata } from 'next';
import { Suspense } from 'react';
import { InvitePage } from '@/components/InvitePage';

const TITLE = 'You’re invited to a PingUp group';

export const metadata: Metadata = { title: TITLE, robots: { index: false, follow: false }, alternates: { canonical: null } };

export default function Page({ params }: PageProps<'/g/[code]'>) {
  return (
    <Suspense>
      {params.then(({ code }) => (
        <InvitePage kind="g" title={TITLE} body="Open the invite in the app to see the group and choose whether to join." code={/^[\w-]{4,64}$/.test(code) ? code : null} />
      ))}
    </Suspense>
  );
}
