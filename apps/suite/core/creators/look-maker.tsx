'use client';

// core/creators/look-maker.tsx - the meeting point between a look maker and the app the look is for.
//
// Halo owns the editor that turns a template into an animation (features/halo/components/LookMaker.tsx).
// Umbra knows what to do with the result: save it as a Flicker's look and carry on to the Flicker form
// (features/umbra/components/FlickerLookHost.tsx). Neither imports the other. The page puts the host
// around the maker, and the maker finds its host here.

import { createContext, useContext } from 'react';

export interface LookMakerHost {
  /** The name the look starts with, until the person types their own. */
  defaultName: string;
  /** Keep the finished animation. Throws an Error with a message for the person if it can't be saved. */
  save: (animation: unknown, color: string) => Promise<void>;
  /** Where "back" goes. */
  back: { href: string; label: string };
}

export const LookMakerHostContext = createContext<LookMakerHost | null>(null);

export function useLookMakerHost(): LookMakerHost {
  const host = useContext(LookMakerHostContext);
  if (!host) throw new Error('A look maker needs a host around it (LookMakerHostContext).');
  return host;
}
