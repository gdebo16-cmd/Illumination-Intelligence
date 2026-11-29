'use client';

// features/prism/plugin-view.tsx - how Prism's assets show up outside Prism (core/creators/views.tsx):
// a picture is drawn as itself; a video shows its first frame and plays, silently, while the
// pointer is over it (or straight away when it is the one shown big).

import type { AssetView, CreatorView } from '@/core/creators/views';

function PrismPreview({ asset, large }: { asset: AssetView; large?: boolean }) {
  if (asset.type === 'video') {
    if (asset.status !== 'done') return <span className="asset-preview-note">{asset.status === 'working' ? 'Being made…' : 'This video failed'}</span>;
    const address = `/api/prism/videos/${asset.id}`;
    return (
      <video
        className="asset-preview-media"
        src={large ? address : undefined}
        poster={`${address}?poster=1`}
        muted
        loop
        playsInline
        controls={large}
        autoPlay={large}
        preload="none"
        // A small one only fetches the video when the pointer arrives, so a page of them stays light.
        // A mouse pointer only: a finger "arrives" every time a drag to scroll starts on a tile.
        onPointerEnter={(e) => {
          if (large || e.pointerType !== 'mouse') return;
          const video = e.currentTarget;
          if (!video.src) video.src = address;
          void video.play().catch(() => {});
        }}
        onPointerLeave={(e) => {
          if (!large) e.currentTarget.pause();
        }}
      />
    );
  }
  // A plain <img>: the picture comes from this app's own address, already the size it was made.
  // eslint-disable-next-line @next/next/no-img-element
  return <img className="asset-preview-media" src={`/api/prism/images/${asset.id}`} alt="" loading="lazy" />;
}

export const prismView: CreatorView = {
  name: 'Prism',
  Preview: PrismPreview,
  openUrl: (asset) => `/prism?asset=${encodeURIComponent(asset.id)}`,
};
