import { Suspense, type ReactNode } from 'react';
import { redirect } from 'next/navigation';
import { getCurrentUserId } from '@/core/db/user';
import { CreatorViews } from '@/features/views';

// Every product in the suite needs a selected profile.
async function UserGate({ children }: { children: ReactNode }) {
  const userId = await getCurrentUserId();
  if (!userId) redirect('/select-user');
  return <>{children}</>;
}

export default function AppsLayout({ children }: { children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      {/* Every creator's preview, for anything that draws an asset (core/creators/views.tsx). */}
      <UserGate>
        <CreatorViews>{children}</CreatorViews>
      </UserGate>
    </Suspense>
  );
}
