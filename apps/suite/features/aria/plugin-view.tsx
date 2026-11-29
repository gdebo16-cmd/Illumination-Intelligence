'use client';

// features/aria/plugin-view.tsx - how a sound shows up outside Aria (core/creators/views.tsx).
// A sound has nothing to look at, so its preview is a card with a play button; shown big, it is the
// browser's own player. The file is only fetched when it is played.

import { useRef, useState } from 'react';
import type { AssetView, CreatorView } from '@/core/creators/views';

// Only one sound plays at a time: starting one pauses the one before (a tile's and the big player's alike).
let nowPlaying: HTMLAudioElement | null = null;
const onlyOne = (e: React.SyntheticEvent<HTMLAudioElement>) => {
  if (nowPlaying && nowPlaying !== e.currentTarget) nowPlaying.pause();
  nowPlaying = e.currentTarget;
};

function AriaPreview({ asset, large }: { asset: AssetView; large?: boolean }) {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  if (asset.status !== 'done') return <span className="asset-preview-note">{asset.status === 'working' ? 'Being made…' : 'This sound failed'}</span>;
  const address = `/api/aria/sounds/${asset.id}`;
  if (large) {
    return (
      <span className="asset-preview-sound is-large">
        <span className="asset-preview-sound-waves" aria-hidden="true" />
        <audio src={address} controls autoPlay preload="auto" onPlay={onlyOne} />
      </span>
    );
  }
  // A span that behaves as a button: the tile around it is already a <button>, and one may not sit inside another.
  const toggle = (e: React.SyntheticEvent) => {
    e.stopPropagation();
    e.preventDefault();
    const audio = player.current;
    if (!audio) return;
    if (audio.paused) void audio.play().catch(() => {});
    else audio.pause();
  };
  return (
    <span className="asset-preview-sound">
      <span className="asset-preview-sound-waves" aria-hidden="true" />
      <span
        role="button"
        tabIndex={0}
        className="asset-preview-sound-play"
        aria-label={playing ? 'Pause' : 'Play'}
        onClick={toggle}
        onKeyDown={(e) => (e.key === 'Enter' || e.key === ' ') && toggle(e)}
      >
        {playing ? '❚❚' : '▶'}
      </span>
      <audio ref={player} src={address} preload="none" onPlay={(e) => { onlyOne(e); setPlaying(true); }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
    </span>
  );
}

export const ariaView: CreatorView = {
  name: 'Aria',
  Preview: AriaPreview,
  openUrl: (asset) => `/aria?asset=${encodeURIComponent(asset.id)}`,
};
