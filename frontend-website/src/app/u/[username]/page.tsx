import type { Metadata } from 'next';
import { Suspense } from 'react';
import { InvitePage } from '@/components/InvitePage';

const TITLE = 'Chat with me on PingUp';

export const metadata: Metadata = { title: TITLE, robots: { index: false, follow: false }, alternates: { canonical: null } };

export default function Page({ params }: PageProps<'/u/[username]'>) {
  return (
    <Suspense>
      {params.then(({ username }) => (
        <InvitePage kind="u" title={TITLE} body="Open this profile in the app to start a chat." code={/^[\w.]{3,40}$/.test(username) ? username : null} />
      ))}
    </Suspense>
  );
}
