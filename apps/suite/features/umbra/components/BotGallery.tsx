'use client';

// /umbra — your bots, each shown as its flame, plus a card to create a new one.

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { isCloudModel } from '@/core/models/catalog';
import { flameColor } from '@/features/umbra/config/umbra';
import Flame from './Flame';
import { useUmbraMode, useUmbraSidebar } from './UmbraShell';
import type { Bot } from './types';

export default function BotGallery() {
  const [bots, setBots] = useState<Bot[] | null>(null);
  const [error, setError] = useState('');
  const [unread, setUnread] = useState(0);
  // The primary Flicker: the one that follows you around the suite (features/umbra/server/primary.ts).
  const [primaryId, setPrimaryId] = useState<string | null>(null);

  const [mode] = useUmbraMode();
  const coder = mode === 'coder';

  // The Flickers on this side of Umbra (Helper or Coder); starts over when the switch changes.
  useEffect(() => {
    let live = true;
    setBots(null);
    fetch(`/api/umbra/bots?mode=${mode}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error ?? 'Could not load your Flickers.');
        const found = await res.json();
        if (live) setBots(found);
      })
      .catch((err: Error) => live && setError(err.message));
    return () => {
      live = false;
    };
  }, [mode]);

  useEffect(() => {
    fetch('/api/umbra/primary')
      .then((res) => (res.ok ? res.json() : { botId: null }))
      .then((data) => setPrimaryId(data.botId ?? null))
      .catch(() => {});
    fetch('/api/umbra/inbox?count=1')
      .then((res) => (res.ok ? res.json() : { unread: 0 }))
      .then((data) => setUnread(data.unread ?? 0))
      .catch(() => {});
  }, []);

  // Pick (or clear) the primary Flicker. The dropdown goes back to the saved choice if saving fails.
  const choosePrimary = (botId: string) => {
    const before = primaryId;
    setPrimaryId(botId || null);
    setError('');
    fetch('/api/umbra/primary', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ botId: botId || null }),
    })
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error ?? 'Could not save your primary Flicker.');
      })
      .catch((err: Error) => {
        setPrimaryId(before);
        setError(err.message);
      });
  };

  // Inbox, Artifacts and Memory live in the side panel, and so does the Code tutor (coding lives
  // there now, away from the everyday Flickers).
  useUmbraSidebar({
    title: 'Umbra',
    items: [
      ...(coder ? [] : [{ label: 'Code tutor', href: '/umbra/tutor' }]),
      { label: 'Inbox', href: '/umbra/inbox', badge: unread },
      { label: 'Artifacts', href: '/umbra/artifacts' },
      { label: 'Memory', href: '/umbra/memory' },
      { label: 'Online spending', href: '/umbra/spending' },
      { label: 'Rebuild the live app', href: '/umbra/rebuild' },
    ],
  });

  return (
    <main className="umbra">
      <div className="umbra-page">
        <div className="umbra-intro">
          <div>
            <h1>{coder ? 'Your Coders' : 'Your Flickers'}</h1>
            <p>{coder ? 'Coding Flickers: they work on the real Raider PC with the local coding models, and ask before anything risky. Tap one to chat.' : 'Each flame is a Flicker with its own personality and purpose. Tap one to chat.'}</p>
          </div>
        </div>

        {error && <p className="umbra-error" role="alert">{error}</p>}

        {!coder && bots && bots.length > 0 && (
          <div className="umbra-primary-pick">
            <span className="umbra-label" id="umbra-primary-label">Primary Flicker</span>
            <select aria-labelledby="umbra-primary-label" value={primaryId ?? ''} onChange={(e) => choosePrimary(e.target.value)}>
              <option value="">None yet</option>
              {bots.map((bot) => (
                <option key={bot.id} value={bot.id}>{bot.name}</option>
              ))}
            </select>
            <span className="umbra-primary-pick-note">The one that follows you around the suite. It can hand work to the others.</span>
          </div>
        )}

        <div className="umbra-grid">
          {bots?.map((bot) => (
            <Link
              key={bot.id}
              href={`/umbra/${bot.id}`}
              className={bot.id === primaryId ? 'umbra-card umbra-card-is-primary' : 'umbra-card'}
              style={{ '--bot-color': flameColor(bot.flame) } as React.CSSProperties}
            >
              {bot.id === primaryId && <span className="umbra-card-primary">Primary</span>}
              {/* Its chats leave this PC and cost a little (Cloud Fish, Kimi, Claude). */}
              {isCloudModel(bot.model) && <span className="umbra-card-online" title="This Flicker thinks online: its chats leave this PC and cost a little.">Online</span>}
              <Flame flame={bot.flame} size={110} />
              <span className="umbra-card-name">{bot.name}</span>
              {bot.purpose && <span className="umbra-card-purpose">{bot.purpose}</span>}
            </Link>
          ))}

          <Link href={coder ? '/umbra/new?mode=coder' : '/umbra/new'} className="umbra-card umbra-card-new">
            <span className="umbra-card-plus" aria-hidden>+</span>
            <span className="umbra-card-name">{coder ? 'Create a coder' : 'Create a Flicker'}</span>
            <span className="umbra-card-purpose">{coder ? 'Pick a look and a coding model' : 'Pick a flame and bring it to life'}</span>
          </Link>
        </div>

        {bots === null && !error && <p className="umbra-muted">Gathering your flames…</p>}

      </div>
    </main>
  );
}
