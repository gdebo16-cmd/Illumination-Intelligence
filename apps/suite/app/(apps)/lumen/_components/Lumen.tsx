'use client';

import { useEffect } from 'react';
import { useRouter } from 'next/navigation';
import AppShell from '@/components/AppShell';
import { useChat } from './ChatContext';
import ChatSidebar from './ChatSidebar';
import Chat from './ChatContent';

// Lumen's page: the chat list in the side panel, the chat itself in the middle. The app switcher
// sits beside the message box (ChatContent), not in the corner, so the header leaves it out.
const Lumen = () => {
  const { panel } = useChat();
  // Project Twilight: once a profile has a primary Flicker (lib/umbra/primary.ts), its chat is
  // where Lumen's conversations live (they were copied into its threads), so Lumen opens that.
  // /lumen?classic=1 still shows this older page and the original conversations.
  const router = useRouter();
  useEffect(() => {
    if (new URLSearchParams(window.location.search).has('classic')) return;
    fetch('/api/umbra/primary', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { botId: null }))
      .then((data: { botId?: string | null }) => {
        if (data.botId) router.replace(`/umbra/${data.botId}`);
      })
      .catch(() => {});
  }, [router]);

  return (
    <AppShell appId="lumen" launcher={false} sidebar={{ panel, title: 'Chats', label: 'chat list', content: <ChatSidebar /> }}>
      <main>
        <Chat />
      </main>
    </AppShell>
  );
};

export default Lumen;
