'use client';

// features/eos/components/RegionGrid.tsx - the 12-column grid the regions sit on.
//
// This is the ONLY file that knows about the grid dragging library (react-grid-layout). Everything
// else in Eos works with plain regions (x, y, w, h). If the library has to be swapped, this file
// is all that changes.
//
// What the library needs to work by touch (iPad), found by reading it (2026-11-29):
//   - It takes over a finger that lands on anything draggable, so the page could not be scrolled
//     from there. So only a region's small grip (".eos-region-grip") moves it; a finger anywhere
//     else on a region scrolls the page as usual.
//   - Its resize corner is 20 pixels and only shows under a mouse pointer. eos.css makes it always
//     visible and big enough for a finger.
//   - The grip and the corner have "touch-action: none" (eos.css), which tells the browser not to
//     start scrolling when a finger lands on them.
// Regions never overlap and float up to fill a gap ("vertical compaction", the library's default),
// which is the "no free placement" rule of the plan.

import { useMemo, type ReactNode } from 'react';
import ReactGridLayout, { useContainerWidth, type Layout } from 'react-grid-layout';
import 'react-grid-layout/css/styles.css';
import { COLUMNS, GAP, ROW_HEIGHT, rowsNeeded, type Region } from '../config';

export interface RegionBox {
  id: string;
  x: number;
  y: number;
  w: number;
  h: number;
}

export default function RegionGrid({
  regions,
  renderRegion,
  onArrange,
}: {
  regions: Region[];
  /** Draws what is inside one region. */
  renderRegion: (region: Region) => ReactNode;
  /** Called with every region's place whenever one was moved or resized (others may have shifted to make room). */
  onArrange: (boxes: RegionBox[]) => void;
}) {
  const { width, containerRef, mounted } = useContainerWidth();
  const layout = useMemo(
    () =>
      regions.map((r) => {
        const least = rowsNeeded(r);
        return { i: r.id, x: r.x, y: r.y, w: r.w, h: Math.max(r.h, least), minW: 2, minH: least };
      }),
    [regions],
  );
  // The faint column stripes behind the regions: 12 columns with a gap between each.
  const column = (width - GAP * (COLUMNS - 1)) / COLUMNS;

  return (
    <div ref={containerRef} className="eos-grid" style={{ '--eos-col': `${column}px`, '--eos-gap': `${GAP}px` } as React.CSSProperties}>
      {mounted && (
        <ReactGridLayout
          width={width}
          layout={layout}
          gridConfig={{ cols: COLUMNS, rowHeight: ROW_HEIGHT, margin: [GAP, GAP], containerPadding: [0, 0] }}
          dragConfig={{ handle: '.eos-region-grip' }}
          resizeConfig={{ handles: ['se'] }}
          onLayoutChange={(next: Layout) => onArrange(next.map(({ i, x, y, w, h }) => ({ id: i, x, y, w, h })))}
        >
          {regions.map((region) => (
            <div key={region.id}>{renderRegion(region)}</div>
          ))}
        </ReactGridLayout>
      )}
    </div>
  );
}
