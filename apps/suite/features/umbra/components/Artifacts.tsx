'use client';

// /umbra/artifacts — what your Flickers have made (documents, web pages, images, code):
// <document> blocks from chats and task reports, and files a Flicker saved.
//
// The page is a gallery. Under the heading is one bar: tabs for the kinds of thing on the left,
// and on the right a search box, a sort menu (which can also narrow the list to one Flicker), a
// switch between a grid of tiles and a plain list, and a "new" button. Under the bar is "Make
// something new": a row of colored tiles that slides sideways, one per kind of thing. A tile opens
// a Flicker's chat with the request already begun. Each artifact is shown as two stacked pages with
// the start of its real text on the front one (ArtifactThumb).

import Link from 'next/link';
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { ArtifactThumb, DocumentPanel, pagePreview, useArtifacts, type ArtifactSummary, type OpenDocument } from '@/core/chat/documents';
import { formatArtifactSize, formatLabel, type ArtifactFormat } from '@/core/chat/document-blocks';
import type { Bot } from './types';

/** "Nov 25", with the year added when it isn't this year. */
const day = (iso: string) => {
  const date = new Date(iso);
  const sameYear = date.getFullYear() === new Date().getFullYear();
  return date.toLocaleDateString('en-US', sameYear ? { month: 'short', day: 'numeric' } : { month: 'short', day: 'numeric', year: 'numeric' });
};

// ---------------------------------------------------------------- the choices in the bar
const TABS = [
  { id: 'all', name: 'All', formats: null },
  { id: 'documents', name: 'Documents', formats: ['markdown'] },
  { id: 'web', name: 'Web pages', formats: ['html', 'react'] },
  { id: 'pictures', name: 'Pictures', formats: ['svg', 'mermaid'] },
  { id: 'code', name: 'Code', formats: ['code'] },
] as const satisfies readonly { id: string; name: string; formats: readonly ArtifactFormat[] | null }[];
type TabId = (typeof TABS)[number]['id'];

const SORTS = [
  { id: 'newest', name: 'Newest first' },
  { id: 'oldest', name: 'Oldest first' },
  { id: 'name', name: 'Name, A to Z' },
  { id: 'biggest', name: 'Biggest first' },
] as const;
type SortId = (typeof SORTS)[number]['id'];

/** "Make something new": one tile per kind of thing. `ask` is the start of the request typed into the chat. */
const NEW_THINGS: readonly { format: ArtifactFormat; name: string; ask: string }[] = [
  { format: 'markdown', name: 'Document', ask: 'Write a document about ' },
  { format: 'html', name: 'Web page', ask: 'Build a web page that ' },
  { format: 'svg', name: 'Picture', ask: 'Draw a picture of ' },
  { format: 'mermaid', name: 'Diagram', ask: 'Draw a diagram of ' },
  { format: 'react', name: 'Component', ask: 'Make a React component that ' },
  { format: 'code', name: 'Code', ask: 'Write code that ' },
];

const VIEWS = ['grid', 'list'] as const;
type ViewId = (typeof VIEWS)[number];

const BY_SORT: Record<SortId, (a: ArtifactSummary, b: ArtifactSummary) => number> = {
  newest: (a, b) => b.updatedAt.localeCompare(a.updatedAt),
  oldest: (a, b) => a.updatedAt.localeCompare(b.updatedAt),
  name: (a, b) => a.title.localeCompare(b.title, undefined, { sensitivity: 'base', numeric: true }),
  biggest: (a, b) => b.size - a.size,
};

// ---------------------------------------------------------------- a choice the browser remembers
const CHANGED = 'umbra-artifacts-choice';
/** Choices the browser refused to save (storage blocked or full). They hold until the page is left. */
const unsaved = new Map<string, string>();

/**
 * A choice kept in the browser (localStorage), so the page opens the way you left it. Read with
 * useSyncExternalStore: the server and the first paint use `fallback`, then the saved choice
 * takes over, so the two never disagree about what was drawn.
 */
function useRemembered<T extends string>(key: string, allowed: readonly T[], fallback: T): [T, (value: T) => void] {
  const subscribe = useCallback((changed: () => void) => {
    window.addEventListener('storage', changed);
    window.addEventListener(CHANGED, changed);
    return () => {
      window.removeEventListener('storage', changed);
      window.removeEventListener(CHANGED, changed);
    };
  }, []);
  const saved = useSyncExternalStore(
    subscribe,
    () => {
      if (unsaved.has(key)) return unsaved.get(key)!;
      try {
        return window.localStorage.getItem(key);
      } catch {
        return null; // some browsers refuse storage
      }
    },
    () => null,
  );
  const set = useCallback(
    (value: T) => {
      try {
        window.localStorage.setItem(key, value);
        unsaved.delete(key);
      } catch {
        unsaved.set(key, value); // not saved, but it holds until the page is left
      }
      window.dispatchEvent(new Event(CHANGED));
    },
    [key],
  );
  return [allowed.includes(saved as T) ? (saved as T) : fallback, set];
}

// ---------------------------------------------------------------- the bar's symbols
const Symbol = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" width="19" height="19" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
    <path d={d} />
  </svg>
);
const SYMBOL = {
  search: 'M11 4a7 7 0 1 0 0 14 7 7 0 0 0 0-14ZM20 20l-4-4',
  sort: 'M4 7h16M7 12h10M10 17h4',
  list: 'M9 7h11M9 12h11M9 17h11M4.5 7h.01M4.5 12h.01M4.5 17h.01',
  grid: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
  plus: 'M12 5v14M5 12h14',
  next: 'M9 6l6 6-6 6',
  back: 'M15 6l-6 6 6 6',
};

export default function Artifacts({ source }: { source?: string }) {
  const { artifacts, error, open, remove } = useArtifacts('umbra', source);
  const [openDoc, setOpenDoc] = useState<OpenDocument | null>(null);
  // Known Flickers, so a tile can offer a link back to their chat.
  const [flames, setFlames] = useState<Record<string, string>>({});

  const [tab, setTab] = useState<TabId>('all');
  const [sort, setSort] = useRemembered<SortId>('umbra.artifacts.sort', SORTS.map((s) => s.id), 'newest');
  const [view, setView] = useRemembered<ViewId>('umbra.artifacts.view', VIEWS, 'grid');
  /** Narrow the list to one Flicker's artifacts ('' = everyone's). Only on the page for all Flickers. */
  const [maker, setMaker] = useState('');
  const [searching, setSearching] = useState(false);
  const [words, setWords] = useState('');
  const [menuOpen, setMenuOpen] = useState(false);
  const searchButton = useRef<HTMLButtonElement>(null);
  // "Make something new" asks this Flicker: the one whose page this is, or your main one.
  const [mainFlicker, setMainFlicker] = useState<string | null>(null);
  const asked = source ?? mainFlicker;
  // The row of tiles, and which of its two arrows are needed (none when every tile fits).
  const row = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState({ back: false, next: false });

  useEffect(() => {
    (fetch('/api/umbra/bots').then((r) => (r.ok ? r.json() : [])) as Promise<Bot[]>)
      .then((bots) => {
        const map: Record<string, string> = {};
        for (const b of bots) map[b.id] = b.flame;
        setFlames(map);
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (source) return;
    fetch('/api/umbra/primary')
      .then((r) => (r.ok ? r.json() : { botId: null }))
      .then((data: { botId?: string | null }) => setMainFlicker(data.botId ?? null))
      .catch(() => {});
  }, [source]);

  // Show an arrow only on a side that has tiles out of sight. Checked when the row slides or changes size.
  useEffect(() => {
    const el = row.current;
    if (!el) return;
    const check = () => {
      const back = el.scrollLeft > 4;
      const next = el.scrollLeft + el.clientWidth < el.scrollWidth - 4;
      setMore((was) => (was.back === back && was.next === next ? was : { back, next }));
    };
    check();
    el.addEventListener('scroll', check, { passive: true });
    const watcher = new ResizeObserver(check);
    watcher.observe(el);
    return () => {
      el.removeEventListener('scroll', check);
      watcher.disconnect();
    };
  }, []);
  /** Slide the row most of its own width, one way or the other. */
  const slide = (way: 1 | -1) => row.current?.scrollBy({ left: way * row.current.clientWidth * 0.8, behavior: 'smooth' });
  /** Where a "Make something new" tile goes: the Flicker's chat, with the request begun. With no main Flicker picked yet, Umbra, to pick one. */
  const askLink = (ask: string) => (asked ? `/umbra/${asked}?ask=${encodeURIComponent(ask)}` : '/umbra');

  // The sort menu closes when you click anywhere else, or press Escape.
  useEffect(() => {
    if (!menuOpen) return;
    const away = (e: PointerEvent) => {
      if (!(e.target as Element).closest?.('.artifact-menu, .artifact-sort')) setMenuOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setMenuOpen(false);
    };
    document.addEventListener('pointerdown', away);
    document.addEventListener('keydown', escape);
    return () => {
      document.removeEventListener('pointerdown', away);
      document.removeEventListener('keydown', escape);
    };
  }, [menuOpen]);

  const show = async (a: ArtifactSummary) => {
    const doc = await open(a);
    if (doc) setOpenDoc(doc);
  };

  const discard = (a: ArtifactSummary) => {
    if (window.confirm(`Delete the artifact "${a.title}"? The chat it came from stays.`)) void remove(a);
  };

  const sourceName = source ? artifacts?.[0]?.sourceName : undefined;
  const chatLink = (a: ArtifactSummary) => `/umbra/${a.sourceId}`;

  /** The Flickers that made something, for the "Made by" part of the sort menu. */
  const makers = useMemo(() => {
    const names = new Map<string, string>();
    for (const a of artifacts ?? []) if (!names.has(a.sourceId)) names.set(a.sourceId, a.sourceName);
    return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [artifacts]);
  // A Flicker whose last artifact was just deleted is no longer in the list: fall back to everyone.
  const madeBy = makers.some((m) => m.id === maker) ? maker : '';

  /** Only the tabs that have something in them (All is always there). */
  const tabs = useMemo(
    () => TABS.filter((t) => t.formats === null || (artifacts ?? []).some((a) => (t.formats as readonly string[]).includes(a.format))),
    [artifacts],
  );
  const formats = (tabs.find((t) => t.id === tab) ?? TABS[0]).formats as readonly string[] | null;

  const shown = useMemo(() => {
    const wanted = words.trim().toLowerCase();
    return (artifacts ?? [])
      .filter((a) => !formats || formats.includes(a.format))
      .filter((a) => !madeBy || a.sourceId === madeBy)
      // A picture's preview is its drawing instructions, not words anyone reads, so it is left out.
      .filter((a) => !wanted || `${a.title} ${a.sourceName} ${a.format === 'svg' ? '' : a.preview}`.toLowerCase().includes(wanted))
      .sort(BY_SORT[sort]);
  }, [artifacts, formats, madeBy, words, sort]);

  const closeSearch = () => {
    setSearching(false);
    setWords('');
  };

  return (
    <main className="umbra">
      <div className="umbra-page">
        {source ? (
          <Link href="/umbra/artifacts" className="umbra-back">← All artifacts</Link>
        ) : (
          <Link href="/umbra" className="umbra-back">← Your Flickers</Link>
        )}
        {/* The library holds what the creators made (pictures, videos, figures, fonts); this page holds what Flickers wrote. */}
        <Link href="/library" className="umbra-back artifact-library-link">Pictures, videos and 3D figures are in the Library →</Link>
        <h1 className="artifact-heading">{sourceName ? `${sourceName}’s artifacts` : 'Artifacts'}</h1>

        <div className="artifact-bar">
          <div className="artifact-tabs" role="group" aria-label="Kind of artifact">
            {tabs.map((t) => (
              <button key={t.id} type="button" aria-pressed={(formats === null ? 'all' : tab) === t.id} onClick={() => setTab(t.id)}>
                {t.name}
              </button>
            ))}
          </div>

          <div className="artifact-tools">
            {searching && (
              <input
                className="artifact-search"
                type="search"
                autoFocus
                placeholder="Search your artifacts"
                aria-label="Search your artifacts"
                value={words}
                onChange={(e) => setWords(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key !== 'Escape') return;
                  closeSearch();
                  searchButton.current?.focus();
                }}
              />
            )}
            <button type="button" ref={searchButton} className="artifact-tool" aria-label="Search" title={searching ? 'Close search' : 'Search'} aria-expanded={searching} onClick={() => (searching ? closeSearch() : setSearching(true))}>
              <Symbol d={SYMBOL.search} />
            </button>
            <button
              type="button"
              className={`artifact-tool artifact-sort${madeBy ? ' is-narrowed' : ''}`}
              aria-label={madeBy ? 'Sort (showing one Flicker only)' : 'Sort'}
              title="Sort"
              aria-haspopup="true"
              aria-expanded={menuOpen}
              onClick={() => setMenuOpen((is) => !is)}
            >
              <Symbol d={SYMBOL.sort} />
            </button>
            {menuOpen && (
              <div
                className="artifact-menu"
                role="group"
                aria-label="Sort"
                onBlur={(e) => {
                  // Tabbing out of the choices closes them (unless focus only went back to the Sort button).
                  const to = e.relatedTarget as Element | null;
                  if (!to?.closest?.('.artifact-menu, .artifact-sort')) setMenuOpen(false);
                }}
              >
                <span className="artifact-menu-label">Sort by</span>
                {SORTS.map((s) => (
                  <button key={s.id} type="button" aria-pressed={sort === s.id} onClick={() => { setSort(s.id); setMenuOpen(false); }}>
                    {s.name}
                  </button>
                ))}
                {!source && makers.length > 1 && (
                  <>
                    <span className="artifact-menu-label">Made by</span>
                    <button type="button" aria-pressed={madeBy === ''} onClick={() => { setMaker(''); setMenuOpen(false); }}>
                      Every Flicker
                    </button>
                    {makers.map((m) => (
                      <button key={m.id} type="button" aria-pressed={madeBy === m.id} onClick={() => { setMaker(m.id); setMenuOpen(false); }}>
                        {m.name}
                      </button>
                    ))}
                  </>
                )}
              </div>
            )}
            <button
              type="button"
              className="artifact-tool"
              aria-label={view === 'grid' ? 'Show as a list' : 'Show as a grid'}
              title={view === 'grid' ? 'Show as a list' : 'Show as a grid'}
              onClick={() => setView(view === 'grid' ? 'list' : 'grid')}
            >
              <Symbol d={view === 'grid' ? SYMBOL.list : SYMBOL.grid} />
            </button>
            <Link href={asked ? `/umbra/${asked}` : '/umbra'} className="artifact-tool" aria-label="Ask a Flicker to make something" title="Ask a Flicker to make something">
              <Symbol d={SYMBOL.plus} />
            </Link>

          </div>
        </div>

        <section className="artifact-new" aria-label="Make something new">
          <h2 className="artifact-new-heading">Make something new</h2>
          <div className="artifact-new-frame">
            <div className="artifact-new-row" ref={row}>
              {NEW_THINGS.map((thing, index) => (
                <Link
                  key={thing.format}
                  href={askLink(thing.ask)}
                  className="artifact-new-tile"
                  style={{ '--i': index } as React.CSSProperties}
                  title={asked ? `Ask ${source ? sourceName ?? 'this Flicker' : 'your main Flicker'} for a ${thing.name.toLowerCase()}` : 'Pick a main Flicker first'}
                >
                  <span className={`artifact-new-color artifact-button is-${thing.format}`}>
                    <span className="document-thumb-icon" />
                  </span>
                  <span className="artifact-new-name">{thing.name}</span>
                </Link>
              ))}
            </div>
            {more.back && (
              <button type="button" className="artifact-new-arrow is-back" aria-label="Earlier kinds" onClick={() => slide(-1)}>
                <Symbol d={SYMBOL.back} />
              </button>
            )}
            {more.next && (
              <button type="button" className="artifact-new-arrow is-next" aria-label="More kinds" onClick={() => slide(1)}>
                <Symbol d={SYMBOL.next} />
              </button>
            )}
          </div>
        </section>

        {error && <p className="umbra-error" role="alert">{error}</p>}
        {artifacts === null && !error && <p className="umbra-muted">Loading…</p>}
        {artifacts?.length === 0 && (
          <p className="umbra-muted">No artifacts yet. Ask a Flicker to write a report, build a web page or draw a logo.</p>
        )}
        {artifacts && artifacts.length > 0 && shown.length === 0 && <p className="umbra-muted">Nothing here matches. Try another tab, or clear the search.</p>}

        {/* The key makes the tiles arrive afresh when the view, tab or order changes. */}
        <ul className={view === 'grid' ? 'artifact-grid' : 'artifact-rows'} key={`${view}-${tab}-${sort}-${madeBy}`}>
          {shown.map((a, index) => {
            const flame = flames[a.sourceId];
            const kind = formatLabel(a.format, a.language).split(' · ')[0];
            return (
              // --i is the tile's place in line: each waits a little longer than the one before it,
              // so they arrive one after another (capped so a long list doesn't drag).
              <li key={a.id} className="artifact-tile" style={{ '--i': Math.min(index, 14) } as React.CSSProperties}>
                <button type="button" className={`document-card is-${a.format}`} onClick={() => show(a)}>
                  <ArtifactThumb format={a.format} page={view === 'grid' ? pagePreview(a.format, a.preview, a.title) : undefined} />
                  <span className="document-card-text">
                    <span className="document-card-title">{a.title}</span>
                    <span className="document-card-subtitle">
                      {kind} · {day(a.updatedAt)}
                      {view === 'list' && ` · ${formatArtifactSize(a.size)}`}
                      {!source && ` · ${a.sourceName}`}
                    </span>
                  </span>
                </button>
                <div className="artifact-tile-actions">
                  {flame && <Link href={chatLink(a)}>Chat with {a.sourceName}</Link>}
                  <button type="button" onClick={() => discard(a)}>Delete</button>
                </div>
              </li>
            );
          })}
        </ul>
      </div>
      {openDoc && <DocumentPanel {...openDoc} onClose={() => setOpenDoc(null)} />}
    </main>
  );
}
