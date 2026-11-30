'use client';

// features/views.tsx - the list of every creator's screen half (its preview and where it opens).
//
// Like features/plugins.ts for the server half, this is the one screen file allowed to import from
// every app. It puts the list around the whole app (app/(apps)/layout.tsx), and anything that draws
// an asset asks core for the right preview (useCreatorView in core/creators/views.tsx).

import type { ReactNode } from 'react';
import { CreatorViewsContext, type CreatorView } from '@/core/creators/views';
import { aetherView } from './aether/plugin-view';
import { ariaView } from './aria/plugin-view';
import { astraView } from './astra/plugin-view';
import { eclipseView } from './eclipse/plugin-view';
import { eosView } from './eos/plugin-view';
import { haloView } from './halo/plugin-view';
import { prismView } from './prism/plugin-view';

const VIEWS: Record<string, CreatorView> = { prism: prismView, eclipse: eclipseView, astra: astraView, halo: haloView, aria: ariaView, eos: eosView, aether: aetherView };

export function CreatorViews({ children }: { children: ReactNode }) {
  return <CreatorViewsContext.Provider value={VIEWS}>{children}</CreatorViewsContext.Provider>;
}
