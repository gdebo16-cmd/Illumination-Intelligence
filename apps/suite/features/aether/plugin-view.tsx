'use client';

// features/aether/plugin-view.tsx - how a drawing shows up outside Aether (core/creators/views.tsx):
// its own SVG, as a picture. An <img> runs nothing that is inside an .svg, and the browser only
// fetches it when it comes into view (loading="lazy").

import type { AssetView, CreatorView } from '@/core/creators/views';

function AetherPreview({ asset }: { asset: AssetView }) {
  return (
    <span className="aether-mini">
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={`/api/aether/drawings/${asset.id}/svg`} alt="" loading="lazy" />
    </span>
  );
}

export const aetherView: CreatorView = {
  name: 'Aether',
  Preview: AetherPreview,
  openUrl: (asset) => `/aether?asset=${asset.id}`,
};
