'use client';

// Umbra's frame: the banner header and the side panel (core/shell/AppShell.tsx).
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
import AppShell from '@/core/shell/AppShell';
import PushToggle from './PushToggle';
import useSidebar from '@/core/shell/hooks/use-sidebar';
import type { BotMode } from '@/features/umbra/config/umbra';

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

/** A titled list under the main one, e.g. a Flicker's latest conversations with a "View all" link. */
export interface UmbraSideGroup {
  title: string;
  action?: { label: string; href: string };
  items: UmbraSideItem[];
}

export interface UmbraSidebar {
  /** The panel's heading, e.g. the Flicker's name. */
  title: string;
  items: UmbraSideItem[];
  /** A model picker, shown under the list (a Flicker's chat). */
  model?: { value: string; options: readonly { id: string; name: string }[]; onChange: (id: string) => void };
  groups?: UmbraSideGroup[];
}

const SetSidebar = createContext<(sidebar: UmbraSidebar | null) => void>(() => {});

// Which side of Umbra you are on: Helper (everyday Flickers) or Coder (coding Flickers). Chosen with
// the switch at the top of the side panel on the Flickers page (/umbra) only, and remembered in this browser.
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
    if (pathname !== '/umbra') router.push('/umbra');
  };

  const row = (item: UmbraSideItem, key: string) =>
    item.href && !item.disabled ? (
      <Link key={key} href={item.href} className="umbra-side-link" onClick={panel.closeOnPhone}>
        <span>{item.label}</span>
        {item.badge ? <span className="umbra-badge">{item.badge}</span> : null}
      </Link>
    ) : (
      <button
        key={key}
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
    );

  const title = sidebar?.title ?? 'Umbra';
  const content = (
    <>
    {pathname === '/umbra' && (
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
    )}
    <nav className="umbra-side-nav" aria-label={title}>
      {(sidebar?.items ?? DEFAULT_ITEMS).map((item, index) => row(item, `${index}:${item.label}`))}
    </nav>
    {sidebar?.model && (
      <label className="umbra-side-model">
        <span className="umbra-side-heading">Model</span>
        <select value={sidebar.model.value} onChange={(e) => sidebar.model?.onChange(e.target.value)} aria-label="Model">
          {sidebar.model.options.map((m) => (
            <option key={m.id} value={m.id}>{m.name}</option>
          ))}
        </select>
      </label>
    )}
    {sidebar?.groups?.map((group) => (
      <nav key={group.title} className="umbra-side-nav umbra-side-group" aria-label={group.title}>
        <div className="umbra-side-group-head">
          <span className="umbra-side-heading">{group.title}</span>
          {group.action && (
            <Link href={group.action.href} className="umbra-side-action" onClick={panel.closeOnPhone}>{group.action.label}</Link>
          )}
        </div>
        {group.items.map((item, index) => row(item, `${group.title}:${index}:${item.label}`))}
      </nav>
    ))}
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
  const itemShape = (i: UmbraSideItem) => [i.label, i.href, i.disabled, i.badge, Boolean(i.onClick)];
  const shape = sidebar
    ? JSON.stringify([
        sidebar.title,
        sidebar.items.map(itemShape),
        sidebar.model && [sidebar.model.value, sidebar.model.options.map((o) => o.id)],
        sidebar.groups?.map((g) => [g.title, g.action, g.items.map(itemShape)]),
      ])
    : '';

  useEffect(() => {
    const now = latest.current;
    set(now && {
      title: now.title,
      items: now.items.map((item, index) => ({
        ...item,
        onClick: item.onClick && (() => latest.current?.items[index]?.onClick?.()),
      })),
      model: now.model && { ...now.model, onChange: (id: string) => latest.current?.model?.onChange(id) },
      groups: now.groups?.map((group, g) => ({
        ...group,
        items: group.items.map((item, index) => ({
          ...item,
          onClick: item.onClick && (() => latest.current?.groups?.[g]?.items[index]?.onClick?.()),
        })),
      })),
    });
  }, [shape, set]);

  // Leaving the page takes its things out of the panel.
  useEffect(() => () => set(null), [set]);
}
