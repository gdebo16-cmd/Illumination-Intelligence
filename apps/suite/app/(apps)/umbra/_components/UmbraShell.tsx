'use client';

// Umbra's frame: the banner header and the side panel (components/AppShell.tsx).
//
// What's in the panel depends on the page, so each page says what it wants with useUmbraSidebar():
//
//   useUmbraSidebar(bot && {
//     title: bot.name,
//     items: [
//       { label: 'Tasks', href: `/umbra/${bot.id}/tasks` },
//       { label: 'Clear', onClick: clearChat, disabled: messages.length === 0 },
//     ],
//   });
//
// A page that asks for nothing (or null, e.g. while it's still loading) gets no panel and no ☰ button.

import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import AppShell from '@/components/AppShell';
import PushToggle from './PushToggle';
import useSidebar from '@/hooks/use-sidebar';
import type { BotMode } from '@/config/umbra';

export interface UmbraSideItem {
  label: string;
  /** A page to go to… */
  href?: string;
  /** …or something to do here (e.g. clear the chat). */
  onClick?: () => void;
  disabled?: boolean;
  /** A small count beside the label, e.g. unread reports. */
  badge?: number;
}

export interface UmbraSidebar {
  /** The panel's heading, e.g. the Flicker's name. */
  title: string;
  items: UmbraSideItem[];
}

const SetSidebar = createContext<(sidebar: UmbraSidebar | null) => void>(() => {});

// Which side of Umbra you are on: Helper (everyday Flickers) or Coder (coding Flickers). Chosen with
// the switch at the top of the side panel, and remembered in this browser.
const MODE_KEY = 'umbra-mode';
const ModeContext = createContext<{ mode: BotMode; setMode: (mode: BotMode) => void }>({ mode: 'helper', setMode: () => {} });
/** The side of Umbra you are on, and a way to change it. */
export const useUmbraMode = () => {
  const { mode, setMode } = useContext(ModeContext);
  return [mode, setMode] as const;
};
const DEFAULT_ITEMS: UmbraSideItem[] = [{ label: 'Your Flickers', href: '/umbra' }];

export default function UmbraShell({ children }: { children: ReactNode }) {
  const panel = useSidebar();
  const [sidebar, setSidebar] = useState<UmbraSidebar | null>(null);
  const [mode, setModeState] = useState<BotMode>('helper');
  const router = useRouter();
  const pathname = usePathname();
  useEffect(() => {
    try {
      if (window.localStorage.getItem(MODE_KEY) === 'coder') setModeState('coder');
    } catch {}
  }, []);
  const setMode = useCallback((next: BotMode) => {
    setModeState(next);
    try {
      window.localStorage.setItem(MODE_KEY, next);
    } catch {}
  }, []);
  const pickMode = (next: BotMode) => {
    setMode(next);
    panel.closeOnPhone();
    // The gallery follows the switch, so go back to it from any other page.
    if (pathname !== '/umbra') router.push('/umbra');
  };

  const title = sidebar?.title ?? 'Umbra';
  const content = (
    <>
    <div className="umbra-mode" role="group" aria-label="Umbra side">
      {(['helper', 'coder'] as const).map((side) => (
        <button
          key={side}
          type="button"
          aria-pressed={mode === side}
          className={`umbra-mode-option ${mode === side ? 'is-current' : ''}`}
          onClick={() => pickMode(side)}
        >
          {side === 'helper' ? 'Helper' : 'Coder'}
        </button>
      ))}
    </div>
    <nav className="umbra-side-nav" aria-label={title}>
      {(sidebar?.items ?? DEFAULT_ITEMS).map((item, index) =>
        item.href && !item.disabled ? (
          <Link key={`${index}:${item.label}`} href={item.href} className="umbra-side-link" onClick={panel.closeOnPhone}>
            <span>{item.label}</span>
            {item.badge ? <span className="umbra-badge">{item.badge}</span> : null}
          </Link>
        ) : (
          <button
            key={`${index}:${item.label}`}
            type="button"
            className="umbra-side-link"
            disabled={item.disabled}
            onClick={() => {
              item.onClick?.();
              panel.closeOnPhone();
            }}
          >
            <span>{item.label}</span>
            {item.badge ? <span className="umbra-badge">{item.badge}</span> : null}
          </button>
        ),
      )}
    </nav>
    <PushToggle />
    </>
  );

  return (
    <SetSidebar.Provider value={setSidebar}>
      <ModeContext.Provider value={{ mode, setMode }}>
        <AppShell appId="umbra" sidebar={{ panel, title, label: 'Umbra menu', className: 'umbra-sidebar', content }}>
          {children}
        </AppShell>
      </ModeContext.Provider>
    </SetSidebar.Provider>
  );
}

/** Put these things in Umbra's side panel while this page is open. */
export function useUmbraSidebar(sidebar: UmbraSidebar | null | false | undefined) {
  const set = useContext(SetSidebar);
  // The newest actions, so a button always runs the page's current version (not one from an
  // earlier render with old state in it).
  const latest = useRef(sidebar || null);
  useEffect(() => {
    latest.current = sidebar || null;
  });

  // Only hand the panel a new list when something it shows has changed.
  const shape = sidebar
    ? JSON.stringify([sidebar.title, sidebar.items.map((i) => [i.label, i.href, i.disabled, i.badge, Boolean(i.onClick)])])
    : '';

  useEffect(() => {
    const now = latest.current;
    set(now && {
      title: now.title,
      items: now.items.map((item, index) => ({
        ...item,
        onClick: item.onClick && (() => latest.current?.items[index]?.onClick?.()),
      })),
    });
  }, [shape, set]);

  // Leaving the page takes its things out of the panel.
  useEffect(() => () => set(null), [set]);
}
