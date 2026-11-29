'use client';

// Reads ?thread=<id> from the address and shows that conversation of the Flicker (or its main chat
// when there is none). The address is read here, in the browser, and not in the page file: reading
// it on the server would stop Next.js from showing the page's frame straight away.

import { Suspense } from 'react';
import { useSearchParams } from 'next/navigation';
import BotChat from './BotChat';

function Chat({ botId }: { botId: string }) {
  const threadId = useSearchParams().get('thread') || null;
  // A new key for each conversation, so switching starts the chat screen afresh.
  return <BotChat key={`${botId}:${threadId ?? ''}`} botId={botId} threadId={threadId} />;
}

export default function BotChatWithThread({ botId }: { botId: string }) {
  return (
    <Suspense fallback={null}>
      <Chat botId={botId} />
    </Suspense>
  );
}
