'use client';

// Eos: the drawing board. Plan the pages of an app: put regions (header, sidebar, main) on a
// 12-column grid, fill each with parts from the palette, and set each part's properties. A plan
// has several pages, and a region can be SHARED: drawn once, shown on every page.
//
// The plan is data (features/eos/config.ts). This page only ever changes that data and draws it;
// every change is saved by itself a moment later (PUT /api/eos/plans/<id>), so there is no Save button.
//
//   regions  are moved and resized on the grid          -> RegionGrid.tsx
//   parts    are reordered, or moved to another region  -> startDrag() below
// Both use the browser's pointer events, and neither redraws the page while a finger is moving.
//
// A button or menu item can lead to a page ("Leads to" in its properties), and Preview writes the
// whole plan out as one React component you can click through (features/eos/preview.ts), shown in
// the same side panel as a Flicker's artifacts.
//
// "Build brief" writes the plan out as instructions for a coder (features/eos/brief.ts), in that same panel.
//
// A Flicker can change the same plan (features/eos/server/capabilities.ts). This page asks the
// server every few seconds whether the open plan was changed from elsewhere, and shows the change:
// see the "noticing" effect below. All four steps of B6 (docs/twilight/twilight-plan.md).

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { DocumentPanel } from '@/core/chat/documents';
import AppShell from '@/core/shell/AppShell';
import useSidebar from '@/core/shell/hooks/use-sidebar';
import {
  COLUMNS,
  hasField,
  INPUT_TYPES,
  layoutPlan,
  LIMITS,
  newPage,
  newPart,
  newRegion,
  pageRegions,
  PART_TYPES,
  partType,
  REGION_KINDS,
  regionKind,
  type InputType,
  type Part,
  type PartType,
  type PlanData,
  type Region,
  type RegionKind,
} from '../config';
import { buildBrief } from '../brief';
import { previewCode } from '../preview';
import PartView from './PartView';
import RegionGrid, { type RegionBox } from './RegionGrid';

interface PlanSummary {
  id: string;
  name: string;
  updatedAt: string;
}
interface OpenPlan {
  id: string;
  name: string;
  data: PlanData;
}
/** What the side panel is showing: the clickable preview (code), or the build brief (a document). */
interface SideDoc {
  kind: 'preview' | 'brief';
  content: string;
}
const writeSide = (kind: SideDoc['kind'], p: OpenPlan, pageId?: string): SideDoc => ({ kind, content: kind === 'preview' ? previewCode(p.name, p.data, pageId) : buildBrief(p.name, p.data) });
/** How often to ask whether the open plan was changed from elsewhere (by a Flicker), in milliseconds. */
const NOTICE_EVERY = 4000;
/** What is picked: a region, or one part in it. */
interface Selection {
  regionId: string;
  partId: string | null;
}
/**
 * A part being dragged: where the finger went down, and where the part would land if let go now.
 * Where the finger IS right now is deliberately not in here: that changes many times a second,
 * and keeping it in React's state would redraw the whole page each time. The name that follows
 * the finger is moved by hand instead (startDrag).
 */
interface Drag {
  partId: string;
  label: string;
  startX: number;
  startY: number;
  target: { regionId: string; index: number } | null;
}

/**
 * Where a dragged part would land: the region under the pointer, and the place in its stack.
 * The place is counted among the region's OTHER parts: how many of them have their middle before
 * the pointer (above it in a stack, left of it in a header's row).
 */
function landing(x: number, y: number, partId: string): Drag['target'] {
  const region = document.elementFromPoint(x, y)?.closest<HTMLElement>('[data-eos-region]');
  if (!region?.dataset.eosRegion) return null;
  const row = region.dataset.flow === 'row';
  let index = 0;
  for (const el of region.querySelectorAll<HTMLElement>('[data-eos-part]')) {
    if (el.dataset.eosPart === partId) continue;
    const box = el.getBoundingClientRect();
    if (row ? x > box.left + box.width / 2 : y > box.top + box.height / 2) index++;
  }
  return { regionId: region.dataset.eosRegion, index };
}

export default function Eos() {
  const panel = useSidebar();
  const [plans, setPlans] = useState<PlanSummary[]>([]);
  const [plan, setPlan] = useState<OpenPlan | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [saveState, setSaveState] = useState<'saved' | 'saving' | 'failed'>('saved');
  const [selected, setSelected] = useState<Selection | null>(null);
  // Which page of the plan is on screen. Null means the first.
  const [pageId, setPageId] = useState<string | null>(null);
  const [drag, setDrag] = useState<Drag | null>(null);
  const ghost = useRef<HTMLDivElement>(null);
  // The side panel: the clickable preview or the build brief, written from the plan. Null while it is closed.
  const [side, setSide] = useState<SideDoc | null>(null);
  const shownPage = useRef<string | undefined>(undefined);

  // Saving. `unsaved` is true from a change until that change has been sent.
  const unsaved = useRef(false);
  const latest = useRef<OpenPlan | null>(null);
  useEffect(() => {
    latest.current = plan;
  }, [plan]);

  // For noticing a change made elsewhere: when the open plan was last changed as far as this page
  // knows, how many saves are on their way, and whether a finger (or mouse button) is down.
  const stamp = useRef('');
  const saving = useRef(0);
  const fingerDown = useRef(false);

  const store = useCallback(async (p: OpenPlan, leaving = false) => {
    saving.current++;
    try {
      // keepalive lets the request finish even as the page is being closed.
      const res = await fetch(`/api/eos/plans/${p.id}`, { method: 'PUT', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name: p.name, data: p.data }), keepalive: leaving });
      if (!res.ok) throw new Error('not saved');
      const saved = (await res.json()) as PlanSummary;
      if (latest.current?.id === saved.id) stamp.current = saved.updatedAt;
      setPlans((all) => [saved, ...all.filter((x) => x.id !== saved.id)]);
      if (!unsaved.current) setSaveState('saved');
      // An open preview or brief is written again from what was just saved. Not on every keystroke:
      // the preview starts over each time, and typing a label would restart it letter by letter.
      setSide((old) => (old ? writeSide(old.kind, p, shownPage.current) : old));
    } catch {
      unsaved.current = true; // so the next change, or leaving the page, tries again
      setSaveState('failed');
    } finally {
      saving.current--;
    }
  }, []);

  // A change is saved 0.7 seconds after the last one, so typing a label is one save, not ten.
  useEffect(() => {
    if (!plan || !unsaved.current) return;
    const timer = setTimeout(() => {
      unsaved.current = false;
      void store(plan);
    }, 700);
    return () => clearTimeout(timer);
  }, [plan, store]);

  // Leaving the page (or switching apps on the iPad) before those 0.7 seconds are up: save now.
  useEffect(() => {
    const flush = () => {
      if (!unsaved.current || !latest.current) return;
      unsaved.current = false;
      void store(latest.current, true);
    };
    const hidden = () => {
      if (document.visibilityState === 'hidden') flush();
    };
    window.addEventListener('pagehide', flush);
    document.addEventListener('visibilitychange', hidden);
    return () => {
      window.removeEventListener('pagehide', flush);
      document.removeEventListener('visibilitychange', hidden);
      flush();
    };
  }, [store]);

  const open = useCallback(
    async (id: string) => {
      // The plan being left may have a change still waiting to be saved.
      if (unsaved.current && latest.current) {
        unsaved.current = false;
        await store(latest.current);
      }
      const res = await fetch(`/api/eos/plans/${id}`);
      if (!res.ok) throw new Error('That plan could not be opened.');
      const full = (await res.json()) as OpenPlan & PlanSummary;
      stamp.current = full.updatedAt;
      setPlan({ id: full.id, name: full.name, data: full.data });
      setSelected(null);
      setPageId(null);
      setSide(null);
      setSaveState('saved');
      window.history.replaceState(null, '', `/eos?asset=${full.id}`);
    },
    [store],
  );

  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch('/api/eos/plans');
        if (!res.ok) throw new Error('Your plans could not be loaded.');
        const all = (await res.json()) as PlanSummary[];
        if (cancelled) return;
        setPlans(all);
        // Opened on a chosen plan (/eos?asset=<id>, from the Library): show that one. Otherwise the one changed last.
        const asked = new URLSearchParams(window.location.search).get('asset');
        const first = all.find((p) => p.id === asked) ?? all[0];
        if (first) await open(first.id);
      } catch (err) {
        if (!cancelled) setError((err as Error).message);
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open]);

  // Noticing a change made elsewhere. A Flicker can change the plan that is open here
  // (change_plan), and this page saves the WHOLE plan, so without this the person's next change
  // would quietly undo the Flicker's. Every few seconds, and when the window is come back to, the
  // page asks for the list of plans; if the open one has a newer time than the page knows of, it
  // is fetched and shown. A plan a Flicker just started shows up in the list the same way.
  //
  // It keeps Eos's dragging rule (while a finger is down, React draws nothing): with a finger
  // down it does nothing at all and tries again next time. It also stays out of the way of the
  // person's own work: nothing happens while a change of theirs is waiting to be saved or is
  // being saved, so what they just did is never replaced by an older copy.
  useEffect(() => {
    const down = () => {
      fingerDown.current = true;
    };
    const up = () => {
      fingerDown.current = false;
    };
    const quiet = () => document.visibilityState === 'visible' && !fingerDown.current && !unsaved.current && saving.current === 0;
    let asking = false;
    const look = async () => {
      if (asking || !quiet()) return;
      asking = true;
      try {
        const res = await fetch('/api/eos/plans');
        if (!res.ok) return;
        const all = (await res.json()) as PlanSummary[];
        const mine = latest.current;
        const theirs = mine && all.find((p) => p.id === mine.id);
        const full = mine && theirs && theirs.updatedAt !== stamp.current ? ((await (await fetch(`/api/eos/plans/${mine.id}`)).json()) as OpenPlan & PlanSummary) : null;
        // Things may have moved on while the answers were on their way.
        if (!quiet() || latest.current?.id !== mine?.id) return;
        setPlans((old) => (old.length === all.length && old.every((p, n) => p.id === all[n].id && p.name === all[n].name && p.updatedAt === all[n].updatedAt) ? old : all));
        if (!full?.data) return;
        stamp.current = full.updatedAt;
        const fresh = { id: full.id, name: full.name, data: full.data };
        setPlan(fresh);
        setSide((old) => (old ? writeSide(old.kind, fresh, shownPage.current) : old));
      } catch {
        // No answer this time (the app is restarting, the iPad is offline): ask again next time.
      } finally {
        asking = false;
      }
    };
    // In the "capture" phase, so these hear of every press even if what was pressed keeps it to itself.
    window.addEventListener('pointerdown', down, true);
    window.addEventListener('pointerup', up, true);
    window.addEventListener('pointercancel', up, true);
    window.addEventListener('focus', look);
    const timer = setInterval(look, NOTICE_EVERY);
    return () => {
      window.removeEventListener('pointerdown', down, true);
      window.removeEventListener('pointerup', up, true);
      window.removeEventListener('pointercancel', up, true);
      window.removeEventListener('focus', look);
      clearInterval(timer);
    };
  }, []);

  const startPlan = async () => {
    setError(null);
    try {
      const res = await fetch('/api/eos/plans', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' });
      if (!res.ok) throw new Error('A new plan could not be started.');
      const made = (await res.json()) as OpenPlan & PlanSummary;
      setPlans((all) => [{ id: made.id, name: made.name, updatedAt: made.updatedAt }, ...all]);
      await open(made.id);
      panel.closeOnPhone();
    } catch (err) {
      setError((err as Error).message);
    }
  };

  const removePlan = async (target: PlanSummary) => {
    if (!window.confirm(`Delete the plan “${target.name}”? This can’t be undone.`)) return;
    const res = await fetch(`/api/eos/plans/${target.id}`, { method: 'DELETE' });
    if (!res.ok) return setError('That plan could not be deleted.');
    const rest = plans.filter((p) => p.id !== target.id);
    setPlans(rest);
    if (plan?.id !== target.id) return;
    unsaved.current = false;
    setPlan(null);
    setSide(null);
    window.history.replaceState(null, '', '/eos');
    if (rest[0]) await open(rest[0].id).catch((err) => setError((err as Error).message));
  };

  // ---- Changing the open plan. Every change goes through change(), which marks it to be saved. ----

  const change = (fn: (p: OpenPlan) => OpenPlan) => {
    unsaved.current = true;
    setSaveState('saving');
    setPlan((p) => (p ? fn(p) : p));
  };
  // After any change the whole plan is put in order (layoutPlan in config.ts): regions are made
  // tall enough for their parts and moved apart if they now overlap, on every page. `firstId` is
  // the region that keeps its place while others give way: the one just dropped, resized or added to.
  const changeData = (fn: (d: PlanData) => PlanData, firstId?: string) => change((p) => ({ ...p, data: layoutPlan(fn(p.data), firstId) }));

  // The page on screen, and what it shows: the plan's shared regions, then the page's own.
  const pages = plan?.data.pages ?? [];
  const page = pages.find((p) => p.id === pageId) ?? pages[0];
  const regions = plan ? pageRegions(plan.data, page) : [];
  useEffect(() => {
    shownPage.current = page?.id;
  }, [page?.id]);
  const pageName = (id: string) => pages.find((p) => p.id === id)?.name || (id ? 'Untitled page' : '');
  /** Open the preview or the brief in the side panel; pressing the same button again closes it. */
  const toggleSide = (kind: SideDoc['kind']) => plan && setSide((old) => (old?.kind === kind ? null : writeSide(kind, plan, page?.id)));

  // The regions on screen are changed as ONE list, shared and own together. Afterwards each goes
  // back where it is kept, by its `shared` flag: the plan's shared list, or this page. So turning
  // a region's "On every page" on or off is just flipping that flag.
  const changeRegions = (fn: (regions: Region[]) => Region[], firstId?: string) =>
    changeData((d) => {
      const current = d.pages.find((p) => p.id === page?.id) ?? d.pages[0];
      const next = fn(pageRegions(d, current));
      return { ...d, shared: next.filter((r) => r.shared), pages: d.pages.map((p) => (p.id === current.id ? { ...p, regions: next.filter((r) => !r.shared) } : p)) };
    }, firstId);
  const changeRegion = (id: string, fn: (r: Region) => Region) => changeRegions((all) => all.map((r) => (r.id === id ? fn(r) : r)), id);
  const changePart = (id: string, edit: Partial<Part>) => changeRegions((all) => all.map((r) => ({ ...r, parts: r.parts.map((p) => (p.id === id ? { ...p, ...edit } : p)) })));

  const showPage = (id: string) => {
    setPageId(id);
    setSelected(null);
  };
  const addPage = () => {
    if (!plan || pages.length >= LIMITS.pages) return;
    const made = newPage(plan.data);
    changeData((d) => ({ ...d, pages: [...d.pages, made] }));
    showPage(made.id);
  };
  const renamePage = (name: string) => page && changeData((d) => ({ ...d, pages: d.pages.map((p) => (p.id === page.id ? { ...p, name } : p)) }));
  const removePage = () => {
    if (!page || pages.length < 2) return;
    const own = page.regions.length;
    if (own && !window.confirm(`Delete the page “${page.name}” and the ${own === 1 ? 'region' : `${own} regions`} that are only on it? Regions that are on every page stay.`)) return;
    const at = pages.findIndex((p) => p.id === page.id);
    changeData((d) => ({ ...d, pages: d.pages.filter((p) => p.id !== page.id) }));
    showPage((pages[at + 1] ?? pages[at - 1]).id);
  };
  // A page shows at most LIMITS.regions regions, shared and own together. Sharing one more must
  // not push any OTHER page over that.
  const fullestPage = pages.reduce((most, p) => Math.max(most, p.regions.length), 0);
  const canShareMore = (plan?.data.shared.length ?? 0) + fullestPage < LIMITS.regions;

  const selectedRegion = regions.find((r) => r.id === selected?.regionId) ?? null;
  const selectedPart = selectedRegion?.parts.find((p) => p.id === selected?.partId) ?? null;

  /** A region was let go in a new place, or at a new size. */
  const placeRegion = (box: RegionBox) => changeRegion(box.id, (r) => ({ ...r, x: box.x, y: box.y, w: box.w, h: box.h }));

  const addRegion = (kind: RegionKind) => {
    if (regions.length >= LIMITS.regions) return;
    const made = newRegion(kind, regions);
    changeRegions((all) => [...all, made]);
    setSelected({ regionId: made.id, partId: null });
  };
  const removeRegion = (region: Region) => {
    const everywhere = region.shared && pages.length > 1 ? ' It is on every page, and will go from all of them.' : '';
    if ((region.parts.length || everywhere) && !window.confirm(`Remove “${region.name}”${region.parts.length ? ` and the ${region.parts.length === 1 ? 'part' : `${region.parts.length} parts`} in it` : ''}?${everywhere}`)) return;
    changeRegions((all) => all.filter((r) => r.id !== region.id));
    if (selected?.regionId === region.id) setSelected(null);
  };

  // A tapped palette part goes into the picked region; with none picked, into the main area (or the first region).
  const addTarget = selectedRegion ?? regions.find((r) => r.kind === 'main') ?? regions[0] ?? null;
  const addPart = (type: PartType) => {
    if (!addTarget || addTarget.parts.length >= LIMITS.parts) return;
    const made = newPart(type);
    changeRegion(addTarget.id, (r) => ({ ...r, parts: [...r.parts, made] }));
    setSelected({ regionId: addTarget.id, partId: made.id });
  };
  const removePart = (id: string) => {
    changeRegions((all) => all.map((r) => ({ ...r, parts: r.parts.filter((p) => p.id !== id) })));
    setSelected((s) => (s?.partId === id ? { regionId: s.regionId, partId: null } : s));
  };
  /** Take a part out of wherever it is and put it at `index` of a region's stack (counted without the part itself). */
  const movePart = (partId: string, regionId: string, index: number) => {
    const part = regions.flatMap((r) => r.parts).find((p) => p.id === partId);
    if (!part) return;
    changeRegions((all) =>
      all.map((r) => {
        const others = r.parts.filter((p) => p.id !== partId);
        return r.id === regionId ? { ...r, parts: [...others.slice(0, index), part, ...others.slice(index)] } : { ...r, parts: others };
      }),
      regionId,
    );
    setSelected({ regionId, partId });
  };
  /** One place earlier or later in its own region: the same as a drag, for a keyboard. */
  const nudgePart = (region: Region, part: Part, by: -1 | 1) => {
    const at = region.parts.findIndex((p) => p.id === part.id) + by;
    if (at >= 0 && at < region.parts.length) movePart(part.id, region.id, at);
  };

  /**
   * Dragging a part by its grip. While the drag goes on nothing in the plan changes: a line shows
   * where the part would land, and the part moves once, when it is let go.
   *
   * To stay smooth, the work is done at most once per screen refresh (requestAnimationFrame), the
   * name that follows the finger is moved by hand, and React is only told (setDrag) when the
   * landing place changes, which is a handful of times in a whole drag.
   */
  const startDrag = (e: ReactPointerEvent, part: Part) => {
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    e.preventDefault();
    const pointer = e.pointerId;
    const start = { x: e.clientX, y: e.clientY };
    const at = { ...start };
    let target: Drag['target'] = null;
    let frame = 0;
    const draw = () => {
      frame = 0;
      if (ghost.current) ghost.current.style.transform = `translate3d(${at.x - start.x + 14}px, ${at.y - start.y + 14}px, 0)`;
      const next = landing(at.x, at.y, part.id);
      if (next?.regionId === target?.regionId && next?.index === target?.index) return;
      target = next;
      setDrag((d) => (d ? { ...d, target } : d));
    };
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      at.x = ev.clientX;
      at.y = ev.clientY;
      if (!frame) frame = requestAnimationFrame(draw);
    };
    const finish = (ev: PointerEvent) => {
      if (ev.pointerId !== pointer) return;
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', finish);
      window.removeEventListener('pointercancel', finish);
      if (frame) cancelAnimationFrame(frame);
      target = landing(ev.clientX, ev.clientY, part.id);
      setDrag(null);
      if (ev.type === 'pointerup' && target) movePart(part.id, target.regionId, target.index);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
    target = landing(start.x, start.y, part.id);
    setDrag({ partId: part.id, label: part.label || partType(part.type).name, startX: start.x, startY: start.y, target });
  };

  const renderRegion = (region: Region) => {
    const kind = regionKind(region.kind);
    const landsHere = drag?.target?.regionId === region.id ? drag.target.index : -1;
    const marker = <span key="eos-drop" className="eos-drop" aria-hidden="true" />;
    const items: ReactNode[] = [];
    let place = 0; // counted without the part being dragged, like landing() counts
    for (const part of region.parts) {
      const dragged = drag?.partId === part.id;
      if (!dragged) {
        if (landsHere === place) items.push(marker);
        place++;
      }
      const name = part.label || partType(part.type).name;
      items.push(
        <div
          key={part.id}
          data-eos-part={part.id}
          className={`eos-part ${selected?.partId === part.id ? 'is-selected' : ''} ${dragged ? 'is-dragged' : ''}`}
          style={{ height: partType(part.type).height }}
        >
          <button type="button" className="eos-part-grip" aria-label={`Move ${name}`} title="Drag to move" onPointerDown={(e) => startDrag(e, part)}>
            ⠿
          </button>
          <button type="button" className="eos-part-body" aria-pressed={selected?.partId === part.id} onClick={() => setSelected({ regionId: region.id, partId: part.id })}>
            <PartView part={part} leadsTo={pageName(part.leadsTo)} />
          </button>
        </div>,
      );
    }
    if (landsHere === place) items.push(marker);

    const picked = selected?.regionId === region.id;
    return (
      <section className={`eos-region is-${region.kind} ${region.shared ? 'is-shared' : ''} ${picked ? 'is-selected' : ''}`} data-eos-region={region.id} data-flow={kind.flow} aria-label={region.name}>
        {/* A <div>, not a <header>: the suite styles every <header> as the app's own top bar (core/shell/styles/base.css). */}
        <div className="eos-region-title">
          <span className="eos-region-grip" title="Drag to move" aria-hidden="true">⠿</span>
          <button type="button" className="eos-region-name" aria-pressed={picked && !selected?.partId} onClick={() => setSelected({ regionId: region.id, partId: null })}>
            {region.name}
            {region.name !== kind.name && <small>{kind.name}</small>}
          </button>
          {region.shared && <span className="eos-region-badge" title="This region is on every page">Every page</span>}
          <button type="button" className="eos-region-remove" aria-label={`Remove ${region.name}`} title="Remove" onClick={() => removeRegion(region)}>
            ×
          </button>
        </div>
        <div className={`eos-stack is-${kind.flow}`}>{items.length ? items : <p className="eos-empty">Pick a part from the list to put it here.</p>}</div>
      </section>
    );
  };

  const planList = (
    <div className="eos-sidebar-content">
      <button type="button" className="new-chat-button" onClick={() => void startPlan()}>
        + New plan
      </button>
      <span className="sidebar-separator">Your plans</span>
      <div className="chat-list">
        {plans.map((p) => (
          <div key={p.id} className={`chat-row ${p.id === plan?.id ? 'is-current' : ''}`}>
            <button
              type="button"
              className="chat-button"
              aria-current={p.id === plan?.id}
              onClick={() => {
                void open(p.id).catch((err) => setError((err as Error).message));
                panel.closeOnPhone();
              }}
            >
              {p.id === plan?.id ? plan.name : p.name}
            </button>
            <button type="button" className="chat-delete" aria-label={`Delete plan: ${p.name}`} title="Delete plan" onClick={() => void removePlan(p)}>
              ✕
            </button>
          </div>
        ))}
      </div>
    </div>
  );

  const ghostBox = drag && (
    <div ref={ghost} className="eos-ghost" style={{ left: drag.startX, top: drag.startY }} aria-hidden="true">
      {drag.label}
    </div>
  );

  const closeSide = useCallback(() => setSide(null), []);
  const fileStem = plan?.name.replace(/[^\w\- ]+/g, '').trim() || 'plan';
  const overlays = (
    <>
      {ghostBox}
      {plan && side?.kind === 'preview' && (
        <DocumentPanel
          title={`${plan.name || 'Untitled plan'}: preview`}
          content={side.content}
          format="react"
          subtitle="Clickable preview · written from your plan"
          fileName={`${fileStem}-preview.jsx`}
          onClose={closeSide}
        />
      )}
      {plan && side?.kind === 'brief' && (
        <DocumentPanel
          title={`${plan.name || 'Untitled plan'}: build brief`}
          content={side.content}
          format="markdown"
          subtitle="Instructions for a coder · written from your plan"
          fileName={`${fileStem}-build-brief.md`}
          onClose={closeSide}
        />
      )}
    </>
  );

  return (
    <AppShell appId="eos" sidebar={{ panel, title: 'Plans', label: 'plan list', className: 'eos-sidebar', content: planList }} overlays={overlays}>
      <main className={`eos ${drag ? 'is-dragging' : ''}`}>
        {error && <p className="eos-error" role="alert">{error}</p>}

        {!plan && !loading && (
          <section className="eos-welcome">
            <h1>Plan an app’s pages before it’s built</h1>
            <p>Lay out a header, a sidebar and a main area, then fill them with inputs, buttons and tables. It’s a plan, not a drawing: everything snaps into place.</p>
            <button type="button" className="eos-action is-main" onClick={() => void startPlan()}>
              Start a plan
            </button>
          </section>
        )}

        {plan && (
          <div className="eos-work">
            <aside className="eos-palette" aria-label="Parts">
              <h2>Parts</h2>
              <p className="eos-help">{addTarget ? <>Tap one to add it to <strong>{addTarget.name}</strong>.</> : 'Add a region first.'}</p>
              <div className="eos-palette-list">
                {PART_TYPES.map((t) => (
                  <button key={t.id} type="button" className="eos-palette-item" disabled={!addTarget || addTarget.parts.length >= LIMITS.parts} onClick={() => addPart(t.id)}>
                    <span className={`eos-glyph is-${t.id}`} aria-hidden="true" />
                    {t.name}
                  </button>
                ))}
              </div>
            </aside>

            <section className="eos-board" aria-label="The page">
              <div className="eos-bar">
                <input className="eos-name" aria-label="Plan name" value={plan.name} maxLength={LIMITS.name} onChange={(e) => change((p) => ({ ...p, name: e.target.value }))} />
                <span className={`eos-saved is-${saveState}`} role="status">
                  {saveState === 'saved' ? 'Saved' : saveState === 'saving' ? 'Saving…' : 'Not saved. It will try again when you change something.'}
                </span>
                <button type="button" className="eos-action is-main" aria-pressed={side?.kind === 'preview'} title="Click through every page, the way it would work" onClick={() => toggleSide('preview')}>
                  {side?.kind === 'preview' ? 'Close preview' : 'Preview'}
                </button>
                <button type="button" className="eos-action" aria-pressed={side?.kind === 'brief'} title="The whole plan written out as instructions for whoever builds it: copy it, or download it" onClick={() => toggleSide('brief')}>
                  {side?.kind === 'brief' ? 'Close brief' : 'Build brief'}
                </button>
              </div>
              <div className="eos-pages" role="tablist" aria-label="Pages">
                {pages.map((p) => (
                  <button key={p.id} type="button" role="tab" aria-selected={p.id === page?.id} className={`eos-page-tab ${p.id === page?.id ? 'is-current' : ''}`} onClick={() => showPage(p.id)}>
                    {p.name || 'Untitled page'}
                  </button>
                ))}
                <button type="button" className="eos-page-tab is-add" disabled={pages.length >= LIMITS.pages} onClick={addPage}>
                  + Page
                </button>
              </div>
              <div className="eos-bar">
                <span className="eos-bar-label">Add a region</span>
                {REGION_KINDS.map((k) => (
                  <button key={k.id} type="button" className="eos-action" title={k.about} disabled={regions.length >= LIMITS.regions} onClick={() => addRegion(k.id)}>
                    + {k.name}
                  </button>
                ))}
              </div>
              {regions.length ? (
                <RegionGrid regions={regions} renderRegion={renderRegion} onPlace={placeRegion} />
              ) : (
                <p className="eos-empty is-board">This page has no regions yet. Add a header, a sidebar or a main area above.</p>
              )}
            </section>

            <aside className="eos-props" aria-label="Properties">
              <h2>Properties</h2>
              {selectedPart && selectedRegion ? (
                <>
                  <p className="eos-help">{partType(selectedPart.type).name}, in {selectedRegion.name}</p>
                  <label className="eos-field">
                    Label
                    <input value={selectedPart.label} maxLength={LIMITS.text} onChange={(e) => changePart(selectedPart.id, { label: e.target.value })} />
                  </label>
                  {hasField(selectedPart.type, 'inputType') && (
                    <label className="eos-field">
                      Input type
                      <select value={selectedPart.inputType} onChange={(e) => changePart(selectedPart.id, { inputType: e.target.value as InputType })}>
                        {INPUT_TYPES.map((t) => (
                          <option key={t.id} value={t.id}>{t.name}</option>
                        ))}
                      </select>
                    </label>
                  )}
                  {hasField(selectedPart.type, 'placeholder') && (
                    <label className="eos-field">
                      Placeholder
                      <input value={selectedPart.placeholder} maxLength={LIMITS.text} placeholder="The grey hint shown while it’s empty" onChange={(e) => changePart(selectedPart.id, { placeholder: e.target.value })} />
                    </label>
                  )}
                  {hasField(selectedPart.type, 'leadsTo') && (
                    <>
                      <label className="eos-field">
                        Leads to
                        <select value={selectedPart.leadsTo} onChange={(e) => changePart(selectedPart.id, { leadsTo: e.target.value })}>
                          <option value="">Nowhere</option>
                          {pages.map((p) => (
                            <option key={p.id} value={p.id}>{p.name || 'Untitled page'}{p.id === page?.id ? ' (this page)' : ''}</option>
                          ))}
                        </select>
                      </label>
                      <p className="eos-help">{selectedPart.leadsTo ? `In the preview, pressing it opens ${pageName(selectedPart.leadsTo)}.` : 'Pick a page, and pressing it in the preview opens that page.'}</p>
                    </>
                  )}
                  <div className="eos-props-row">
                    <button type="button" className="eos-action" disabled={selectedRegion.parts[0]?.id === selectedPart.id} onClick={() => nudgePart(selectedRegion, selectedPart, -1)}>
                      Move earlier
                    </button>
                    <button type="button" className="eos-action" disabled={selectedRegion.parts.at(-1)?.id === selectedPart.id} onClick={() => nudgePart(selectedRegion, selectedPart, 1)}>
                      Move later
                    </button>
                  </div>
                  <button type="button" className="eos-action is-danger" onClick={() => removePart(selectedPart.id)}>
                    Remove this part
                  </button>
                </>
              ) : selectedRegion ? (
                <>
                  <p className="eos-help">A region: {selectedRegion.w} of {COLUMNS} columns wide, {selectedRegion.parts.length} {selectedRegion.parts.length === 1 ? 'part' : 'parts'}.</p>
                  <label className="eos-field">
                    Name
                    <input value={selectedRegion.name} maxLength={LIMITS.name} onChange={(e) => changeRegion(selectedRegion.id, (r) => ({ ...r, name: e.target.value }))} />
                  </label>
                  <label className="eos-field">
                    Kind
                    <select value={selectedRegion.kind} onChange={(e) => changeRegion(selectedRegion.id, (r) => ({ ...r, kind: e.target.value as RegionKind }))}>
                      {REGION_KINDS.map((k) => (
                        <option key={k.id} value={k.id}>{k.name}: {k.about.toLowerCase()}</option>
                      ))}
                    </select>
                  </label>
                  <label className="eos-check">
                    <input
                      type="checkbox"
                      checked={selectedRegion.shared}
                      disabled={!selectedRegion.shared && !canShareMore}
                      onChange={(e) => changeRegion(selectedRegion.id, (r) => ({ ...r, shared: e.target.checked }))}
                    />
                    On every page
                  </label>
                  <p className="eos-help">
                    {selectedRegion.shared
                      ? 'Drawn once: change it here and it changes on every page. Turn this off to keep it on this page only.'
                      : canShareMore
                        ? 'Turn this on for a top bar, sidebar or menu that every page should have.'
                        : 'Another page is already full, so no more regions can be on every page.'}
                  </p>
                  <button type="button" className="eos-action is-danger" onClick={() => removeRegion(selectedRegion)}>
                    Remove this region
                  </button>
                </>
              ) : page ? (
                <>
                  <p className="eos-help">This page. Tap a region’s name or a part to change that instead.</p>
                  <label className="eos-field">
                    Page name
                    <input value={page.name} maxLength={LIMITS.name} onChange={(e) => renamePage(e.target.value)} />
                  </label>
                  <button type="button" className="eos-action is-danger" disabled={pages.length < 2} onClick={removePage}>
                    Delete this page
                  </button>
                  {pages.length < 2 && <p className="eos-help">A plan keeps at least one page.</p>}
                </>
              ) : null}
            </aside>
          </div>
        )}
      </main>
    </AppShell>
  );
}
