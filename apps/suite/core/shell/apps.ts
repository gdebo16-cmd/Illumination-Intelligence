// The products in Lumen (the suite; it was called Illumination Intelligence until Project Twilight). The nine-dot launcher shows this list in order.
// To add a product: add an entry here and a folder at app/(apps)/<id>/page.tsx, then put its
// banner at public/brand/<id>.png and its icon at public/brand/icons/<id>.png.
// If a product moves to its own server later, set href to its full URL.

type AppStatus = 'live' | 'soon';

export interface SuiteApp {
  id: string;
  name: string;
  tagline: string;
  href: string;
  /** Header banner (symbol + name) in public/brand/. */
  banner: string;
  /** Symbol on its own, see-through background, in public/brand/icons/. Shown in the launcher. */
  icon: string;
  /** Accent color for the app's name on its "coming soon" page. */
  color: string;
  status: AppStatus;
}

const app = (id: string, name: string, tagline: string, color: string, status: AppStatus): SuiteApp => ({
  id,
  name,
  tagline,
  href: `/${id}`,
  banner: `/brand/${id}.png`,
  icon: `/brand/icons/${id}.png`,
  color,
  status,
});

export const APPS: readonly SuiteApp[] = [
  // Chat lives in Umbra now: your primary Flicker's chat took over from the old Lumen chat app.
  app('umbra', 'Umbra', 'Chat and Flickers', '#9b6bff', 'live'),
  app('prism', 'Prism', 'Imagination Station', '#b07cff', 'live'),
  app('astra', 'Astra', 'Font Forger', '#4cd08a', 'live'),
  app('aegis', 'Aegis', 'Digital Guardian', '#3fd8ff', 'live'),
  app('halo', 'Halo', 'Motion Maker', '#f2c14e', 'live'),
  app('eclipse', 'Eclipse', '3D Figure Forge', '#e0484f', 'live'),
  app('aria', 'Aria', 'Sound Studio', '#cfd6dc', 'live'),
  app('eos', 'Eos', 'Drawing Board', '#f78fb3', 'live'),
  app('aether', 'Aether', 'Vector and Icon Maker', '#8fe3c4', 'live'),
  // Not a creator: the one place that shows everything the creators made (core/assets/Library.tsx).
  app('library', 'Library', 'Everything you’ve made', '#bfe3f2', 'live'),
  

];

/**
 * Lumen itself, for a page that belongs to no single app. It is not in the launcher's
 * list; a page uses it as its appId so it gets the same frame, with Lumen's mark in the corner.
 */
export const SUITE: SuiteApp = { ...app('lumen', 'Lumen', 'Your creative AI suite', '#8f93ff', 'live'), href: '/' };

export const getApp = (id: string): SuiteApp => {
  if (id === SUITE.id) return SUITE;
  const found = APPS.find((a) => a.id === id);
  if (!found) throw new Error(`Unknown app "${id}". Add it to core/shell/apps.ts.`);
  return found;
};
