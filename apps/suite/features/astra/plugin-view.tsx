'use client';

// features/astra/plugin-view.tsx - how a font shows up outside Astra (core/creators/views.tsx).
// For now a font is shown by its name on a plain card. Drawing a line of text in the font itself
// needs its letter shapes, which the asset list does not carry; that comes with Astra's own preview.

import type { AssetView, CreatorView } from '@/core/creators/views';

function AstraPreview({ asset }: { asset: AssetView }) {
  return (
    <span className="asset-preview-font">
      <span className="asset-preview-font-sample">Aa</span>
      <span className="asset-preview-font-name">{asset.title}</span>
    </span>
  );
}

export const astraView: CreatorView = {
  name: 'Astra',
  Preview: AstraPreview,
  // Astra's page cannot open on a chosen font yet, so this goes to Astra itself.
  openUrl: () => '/astra',
};
