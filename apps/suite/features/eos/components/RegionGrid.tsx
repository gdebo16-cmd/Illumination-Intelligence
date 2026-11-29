'use client';

// features/eos/components/RegionGrid.tsx - the 12-column grid the regions sit on, and moving and
// resizing a region on it.
//
// This is our own, not a library. The usual library (react-grid-layout) was tried first and felt
// jumpy on the iPad (2026-11-29): on every small finger movement it rearranged all the other
// regions and redrew everything through React. This file does the least possible while a finger
// is down:
//
//   - Only the held region moves, and it is moved DIRECTLY (its style is set by hand, once per
//     screen refresh). React draws nothing during a drag.
//   - The other regions stay still. A dashed box (the "mark") shows where the region will END UP
//     if let go now: not just the nearest grid cell, but the place after room has been made and
//     gaps closed (settle() in features/eos/config.ts, the same sum that runs when the finger
//     lifts). So letting go holds no surprise: the region glides into the box it was shown.
//   - A region moves only by the grip in its title (".eos-region-grip") and is resized only by its
//     corner (".eos-region-corner"). Both have "touch-action: none" (eos.css), which tells the
//     browser not to scroll when a finger lands there; anywhere else on a region scrolls the page.
//
// "Pointer events" are the browser's one set of events for a mouse, a finger and the Pencil.

import { useLayoutEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { COLUMNS, GAP, ROW_HEIGHT, rowsNeeded, settle, type Region } from '../config';

export interface RegionBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

const STEP_Y = ROW_HEIGHT + GAP;
const MIN_COLUMNS = 2;
/** Holding a region this close to the top or bottom of the page scrolls it, this many pixels per refresh. */
const EDGE = 70;
const EDGE_SPEED = 10;
const clamp = (n: number, min: number, max: number) => Math.min(max, Math.max(min, n));

export default function RegionGrid({
  regions,
  renderRegion,
  onPlace,
}: {
  regions: Region[];
  /** Draws what is inside one region. */
  renderRegion: (region: Region) => ReactNode;
  /** Called once when a region is let go somewhere new, with its new place or size. */
  onPlace: (box: RegionBox) => void;
}) {
  const grid = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const items = useRef(new Map<string, HTMLDivElement>());
  const held = useRef<string | null>(null);
  const [width, setWidth] = useState(0);
  // Bumped when a drag ends, so everything is put back where the plan says even if nothing changed.
  const [, setRedraw] = useState(0);

  // How wide the grid is on screen; everything else is worked out from it.
  useLayoutEffect(() => {
    const el = grid.current;
    if (!el) return;
    const watcher = new ResizeObserver(() => setWidth(el.clientWidth));
    watcher.observe(el);
    return () => watcher.disconnect();
  }, []);

  const column = (width - GAP * (COLUMNS - 1)) / COLUMNS;
  const stepX = column + GAP;
  const wide = (w: number) => w * column + (w - 1) * GAP;
  const tall = (h: number) => h * ROW_HEIGHT + (h - 1) * GAP;
  const put = (el: HTMLElement, b: Omit<RegionBox, 'id'>) => {
    el.style.transform = `translate3d(${b.x * stepX}px, ${b.y * STEP_Y}px, 0)`;
    el.style.width = `${wide(b.w)}px`;
    el.style.height = `${tall(b.h)}px`;
  };

  // After every draw, put each region where the plan says. This is done here, by hand, and not
  // with React's `style`, because a drag also sets these by hand: the two must not disagree.
  // The one being held is left alone.
  useLayoutEffect(() => {
    if (width <= 0) return;
    for (const r of regions) {
      const el = items.current.get(r.id);
      if (el && held.current !== r.id) put(el, r);
    }
    // Regions glide to a new place (eos.css, ".eos-grid.is-live"), but not on the very first draw.
    const el = grid.current;
    if (el && !el.classList.contains('is-live')) requestAnimationFrame(() => el.classList.add('is-live'));
  });

  const hold = (e: ReactPointerEvent<HTMLDivElement>, region: Region) => {
    const from = e.target as HTMLElement;
    const moving = !!from.closest('.eos-region-grip');
    if (!moving && !from.closest('.eos-region-corner')) return;
    if (e.pointerType === 'mouse' && e.button !== 0) return;
    const item = e.currentTarget;
    const gridEl = grid.current;
    const markEl = mark.current;
    if (!gridEl || !markEl || held.current) return;
    e.preventDefault();

    const scroller = gridEl.closest<HTMLElement>('.eos');
    const pointer = e.pointerId;
    const start = { x: e.clientX, y: e.clientY, scroll: scroller?.scrollTop ?? 0 };
    const at = { x: e.clientX, y: e.clientY };
    const left0 = region.x * stepX;
    const top0 = region.y * STEP_Y;
    const least = rowsNeeded(region);
    let next: RegionBox = { id: region.id, x: region.x, y: region.y, w: region.w, h: region.h };
    let frame = 0;
    // Where the region would end up if let go now. Worked out again only when the finger crosses
    // into another grid cell, not on every movement.
    let shown = '';
    const showLanding = () => {
      const key = `${next.x},${next.y},${next.w},${next.h}`;
      if (key === shown) return;
      shown = key;
      const after = settle(regions.map((r) => (r.id === region.id ? { ...r, ...next } : r)), region.id).find((r) => r.id === region.id);
      put(markEl, after ?? next);
    };

    held.current = region.id;
    item.classList.add('is-held');
    gridEl.classList.add('is-holding');
    showLanding();
    markEl.style.display = 'block';

    // Once per screen refresh at most, however many movements the finger reports in between.
    const draw = () => {
      frame = 0;
      let scrolling = false;
      if (scroller) {
        const view = scroller.getBoundingClientRect();
        const before = scroller.scrollTop;
        if (at.y < view.top + EDGE) scroller.scrollTop -= EDGE_SPEED;
        else if (at.y > view.bottom - EDGE) scroller.scrollTop += EDGE_SPEED;
        scrolling = scroller.scrollTop !== before;
      }
      const dx = at.x - start.x;
      const dy = at.y - start.y + ((scroller?.scrollTop ?? 0) - start.scroll);
      if (moving) {
        const left = clamp(left0 + dx, 0, width - wide(region.w));
        const top = Math.max(0, top0 + dy);
        item.style.transform = `translate3d(${left}px, ${top}px, 0)`;
        next = { ...next, x: clamp(Math.round(left / stepX), 0, COLUMNS - region.w), y: Math.max(0, Math.round(top / STEP_Y)) };
      } else {
        const w = clamp(wide(region.w) + dx, wide(MIN_COLUMNS), width - left0);
        const h = Math.max(tall(least), tall(region.h) + dy);
        item.style.width = `${w}px`;
        item.style.height = `${h}px`;
        next = { ...next, w: clamp(Math.round((w + GAP) / stepX), MIN_COLUMNS, COLUMNS - region.x), h: Math.max(least, Math.round((h + GAP) / STEP_Y)) };
      }
      showLanding();
      // Room to drag below the last region.
      gridEl.style.minHeight = `${tall(next.y + next.h)}px`;
      if (scrolling) frame = requestAnimationFrame(draw); // keep scrolling while held at the edge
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
      if (frame) {
        cancelAnimationFrame(frame);
        draw(); // the last movement may not have been drawn yet: count it
        if (frame) cancelAnimationFrame(frame);
      }
      held.current = null;
      item.classList.remove('is-held');
      gridEl.classList.remove('is-holding');
      gridEl.style.minHeight = '';
      markEl.style.display = 'none';
      const changed = next.x !== region.x || next.y !== region.y || next.w !== region.w || next.h !== region.h;
      if (ev.type === 'pointerup' && changed) onPlace(next);
      setRedraw((n) => n + 1);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', finish);
    window.addEventListener('pointercancel', finish);
  };

  const rows = regions.reduce((low, r) => Math.max(low, r.y + r.h), 0);

  return (
    <div ref={grid} className="eos-grid" style={{ height: tall(rows), '--eos-col': `${column}px`, '--eos-gap': `${GAP}px` } as React.CSSProperties}>
      <div ref={mark} className="eos-grid-mark" aria-hidden="true" />
      {width > 0 &&
        regions.map((region) => (
          <div
            key={region.id}
            className="eos-grid-item"
            ref={(el) => {
              if (el) items.current.set(region.id, el);
              else items.current.delete(region.id);
            }}
            onPointerDown={(e) => hold(e, region)}
          >
            {renderRegion(region)}
            <span className="eos-region-corner" title="Drag to resize" aria-hidden="true" />
          </div>
        ))}
    </div>
  );
}
