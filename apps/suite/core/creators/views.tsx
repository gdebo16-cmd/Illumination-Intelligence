'use client';

// core/creators/views.tsx - the screen half of the plugin contract (docs/twilight/twilight-contract.md, Part 2).
//
// The server half of a plugin (core/creators/plugin.ts) says what a creator can DO. The screen half
// says how its assets SHOW UP: one small Preview that draws an asset, and where the full creator
// opens on it. A preview is written once per creator and used wherever assets are shown: the
// library today, a chat and the canvas later.
//
// Each creator writes its half in features/<app>/plugin-view.tsx. features/views.tsx lists them and
// puts the list around the whole app (app/(apps)/layout.tsx). Anything that wants to draw an asset
// asks here with useCreatorView(), so no app imports another app to draw its things.

import { createContext, useContext, type ComponentType } from 'react';

/** An asset, as far as a preview needs to know it (the list from GET /api/assets has these). */
export interface AssetView {
  id: string;
  type: string;
  plugin: string;
  title: string;
  status: 'working' | 'done' | 'failed';
  madeBy: 'person' | 'flicker';
  createdAt: string;
}

export interface CreatorView {
  /** The name people see, e.g. "Prism". */
  name: string;
  /** Draws one asset, filling the box it is given. `large` is for the one shown big; small ones should stay light. */
  Preview: ComponentType<{ asset: AssetView; large?: boolean }>;
  /** Where the full creator opens on this asset, when it can. */
  openUrl?: (asset: AssetView) => string;
}

export const CreatorViewsContext = createContext<Record<string, CreatorView>>({});

/** The screen half of one creator's plugin, by the creator's id ("prism"). Undefined for a creator with none. */
export function useCreatorView(plugin: string): CreatorView | undefined {
  return useContext(CreatorViewsContext)[plugin];
}
