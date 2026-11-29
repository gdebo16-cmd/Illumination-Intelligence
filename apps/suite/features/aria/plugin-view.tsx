'use client';

// features/aria/plugin-view.tsx - how a sound shows up outside Aria (core/creators/views.tsx).
// A sound has nothing to look at, so its preview is a card with a play button; shown big, it is the
// browser's own player. The file is only fetched when it is played.

import { useRef, useState } from 'react';
import type { AssetView, CreatorView } from '@/core/creators/views';
import { fromAssetId } from './config';

// Only one sound plays at a time: starting one pauses the one before (a tile's and the big player's alike).
let nowPlaying: HTMLAudioElement | null = null;
const onlyOne = (e: React.SyntheticEvent<HTMLAudioElement>) => {
  if (nowPlaying && nowPlaying !== e.currentTarget) nowPlaying.pause();
  nowPlaying = e.currentTarget;
};

// Drawn shapes, not the ▶ character: an iPhone shows that character as a blue emoji square.
const PlayShape = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z" /></svg>
);
const PauseShape = () => (
  <svg viewBox="0 0 24 24" width="20" height="20" aria-hidden="true" fill="currentColor"><rect x="6" y="5" width="4.5" height="14" rx="1" /><rect x="13.5" y="5" width="4.5" height="14" rx="1" /></svg>
);

function AriaPreview({ asset, large }: { asset: AssetView; large?: boolean }) {
  const player = useRef<HTMLAudioElement>(null);
  const [playing, setPlaying] = useState(false);
  if (asset.status !== 'done') return <span className="asset-preview-note">{asset.status === 'working' ? 'Being made…' : 'This sound failed'}</span>;
  const address = `/api/aria/sounds/${fromAssetId(asset.id).soundId}`;
  // A video with its sound on it. Small, it shows its first frame (only the start of the file is
  // fetched) and stays quiet; shown big, it plays with the sound.
  if (asset.type === 'video') {
    const video = `${address}?video=1`;
    return large
      ? <video className="asset-preview-media" src={video} controls autoPlay loop playsInline />
      : <video className="asset-preview-media" src={`${video}#t=0.1`} muted playsInline preload="metadata" />;
  }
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
        {playing ? <PauseShape /> : <PlayShape />}
      </span>
      <audio ref={player} src={address} preload="none" onPlay={(e) => { onlyOne(e); setPlaying(true); }} onPause={() => setPlaying(false)} onEnded={() => setPlaying(false)} />
    </span>
  );
}

export const ariaView: CreatorView = {
  name: 'Aria',
  Preview: AriaPreview,
  // (A video with sound opens on the sound it came with: they are one row in Aria's list.)
  openUrl: (asset) => `/aria?asset=${encodeURIComponent(fromAssetId(asset.id).soundId)}`,
};
