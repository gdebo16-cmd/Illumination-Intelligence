'use client';

// Reads ?thread=<id> from the address and shows that conversation of the Flicker (or its main chat
// when there is none). Also reads ?ask=<words>: the chat opens with those words already typed in the
// message box, not sent (the Artifacts page's "Make something new" tiles use it). The address is read here, in the browser, and not in the page file: reading
// it on the server would stop Next.js from showing the page's frame straight away.

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import BotChat from './BotChat';

function Chat({ botId }: { botId: string }) {
  const address = useSearchParams();
  const threadId = address.get('thread') || null;
  const ask = (address.get('ask') ?? '').slice(0, 500);
  // A new key for each conversation, so switching starts the chat screen afresh.
  return <BotChat key={`${botId}:${threadId ?? ''}`} botId={botId} threadId={threadId} startWith={ask} />;
}

export default function BotChatWithThread({ botId }: { botId: string }) {
  return (
    <Suspense fallback={null}>
      <Chat botId={botId} />
    </Suspense>
  );
}
