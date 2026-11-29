'use client';

// /umbra/<id>/conversations — every conversation with one Flicker: its main chat first, then the
// others, the one used most recently first. The side panel of a chat lists only the latest few and
// links here with "View all". Each one can be opened, renamed or deleted from this page.

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { flameColor } from '@/features/umbra/config/umbra';
import Flame from './Flame';
import { useUmbraSidebar } from './UmbraShell';
import type { Bot } from './types';

type Thread = { id: string; title: string; createdAt: string; updatedAt: string };

/** "Today, 3:10 PM", "Yesterday", or "Nov 12". */
function when(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return '';
  const days = Math.floor((new Date().setHours(0, 0, 0, 0) - new Date(date).setHours(0, 0, 0, 0)) / 86_400_000);
  if (days <= 0) return `Today, ${date.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' })}`;
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: date.getFullYear() === new Date().getFullYear() ? undefined : 'numeric' });
}

export default function Conversations({ botId }: { botId: string }) {
  const router = useRouter();
  const [bot, setBot] = useState<Bot | null>(null);
  const [threads, setThreads] = useState<Thread[] | null>(null);
  const [error, setError] = useState('');
  const base = `/api/umbra/bots/${botId}`;
  const chat = (threadId?: string) => (threadId ? `/umbra/${botId}?thread=${encodeURIComponent(threadId)}` : `/umbra/${botId}`);

  useEffect(() => {
    Promise.all([fetch(base), fetch(`${base}/threads`, { cache: 'no-store' })])
      .then(async ([botRes, threadRes]) => {
        if (!botRes.ok) throw new Error((await botRes.json().catch(() => ({}))).error ?? 'Could not load this Flicker.');
        setBot(await botRes.json());
        const found = threadRes.ok ? await threadRes.json() : [];
        setThreads(Array.isArray(found) ? found : []);
      })
      .catch((err: Error) => setError(err.message));
  }, [base]);

  const start = async () => {
    const res = await fetch(`${base}/threads`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
    const made = await res.json().catch(() => null);
    if (res.ok && made?.id) router.push(chat(made.id));
    else setError(made?.error ?? 'Could not start a new conversation.');
  };
  const rename = async (thread: Thread) => {
    const title = window.prompt('Name this conversation', thread.title);
    if (!title?.trim()) return;
    const res = await fetch(`${base}/threads/${thread.id}`, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ title }) });
    const saved = await res.json().catch(() => null);
    if (res.ok && saved?.id) setThreads((all) => (all ?? []).map((t) => (t.id === saved.id ? { ...t, title: saved.title } : t)));
    else setError(saved?.error ?? 'Could not rename the conversation.');
  };
  const remove = async (thread: Thread) => {
    if (!window.confirm(`Delete "${thread.title}" and its messages? This can't be undone.`)) return;
    const res = await fetch(`${base}/threads/${thread.id}`, { method: 'DELETE' });
    if (res.ok) setThreads((all) => (all ?? []).filter((t) => t.id !== thread.id));
    else setError((await res.json().catch(() => ({}))).error ?? 'Could not delete the conversation.');
  };

  useUmbraSidebar(bot && {
    title: bot.name,
    items: [
      { label: `Chat with ${bot.name}`, href: chat() },
      { label: 'Tasks', href: `/umbra/${bot.id}/tasks` },
      { label: 'Edit', href: `/umbra/${bot.id}/edit` },
      { label: 'Artifacts', href: `/umbra/artifacts?source=${bot.id}` },
    ],
  });

  if (!bot || !threads) {
    return (
      <main className="umbra">
        <div className="umbra-page">
          <Link href={chat()} className="umbra-back">← Back to the chat</Link>
          {error ? <p className="umbra-error" role="alert">{error}</p> : <p className="umbra-muted">Finding your conversations…</p>}
        </div>
      </main>
    );
  }

  return (
    <main className="umbra" style={{ '--bot-color': flameColor(bot.flame) } as React.CSSProperties}>
      <div className="umbra-page">
        <Link href={chat()} className="umbra-back">← Back to the chat</Link>
        {/* A div, not <header>: the app styles every <header> as its top bar (core/shell/styles). */}
        <div className="umbra-conversations-head">
          <Flame flame={bot.flame} size={56} />
          <div>
            <h1>Conversations with {bot.name}</h1>
            <p className="umbra-muted">{threads.length + 1} in all. The one you used last is at the top.</p>
          </div>
          <button type="button" className="umbra-primary" onClick={() => void start()}>+ New conversation</button>
        </div>
        {error && <p className="umbra-error" role="alert">{error}</p>}
        <ul className="umbra-conversations">
          <li>
            <Link href={chat()} className="umbra-conversation-open">
              <span className="umbra-conversation-title">Main chat</span>
              <span className="umbra-conversation-when">{bot.name}’s first, ongoing chat</span>
            </Link>
          </li>
          {threads.map((thread) => (
            <li key={thread.id}>
              <Link href={chat(thread.id)} className="umbra-conversation-open">
                <span className="umbra-conversation-title">{thread.title}</span>
                <span className="umbra-conversation-when">{when(thread.updatedAt)}</span>
              </Link>
              <button type="button" className="umbra-conversation-act" onClick={() => void rename(thread)}>Rename</button>
              <button type="button" className="umbra-conversation-act is-danger" onClick={() => void remove(thread)}>Delete</button>
            </li>
          ))}
        </ul>
      </div>
    </main>
  );
}
