// features/eos/config.ts - what a plan IS, for both the browser and the server.
//
// Eos is the drawing board: a place to plan an app's pages before anything is built. A plan is
// data, never code (docs/twilight/twilight-plan.md, step B6):
//
//   a plan    holds pages, and the SHARED regions: ones drawn once and shown on every page
//             (a top bar, a sidebar). Change a shared region on any page and it changes on all.
//   a page    has its own regions on a 12-column grid, fitted around the shared ones
//   a region  holds a stack of parts, in order
//   a part    is one typed thing: a text input, a button, a table...
//             A button or a menu item can LEAD TO a page (`leadsTo`, that page's id).
//
// Nothing is nested deeper than that, and nothing is placed freely: a region sits on the grid, a
// part sits in its region's stack. The page and (later) a Flicker change this same data, and
// cleanPlan() below is the one gate everything passes before it is stored.

/** How many columns the grid has. A region's x and w count these. */
export const COLUMNS = 12;
/** One grid row's height on screen, and the gap between regions, in pixels. */
export const ROW_HEIGHT = 24;
export const GAP = 8;

export const REGION_KINDS = [
  { id: 'header', name: 'Header', about: 'A bar across the top', flow: 'row', w: 12, h: 3 },
  { id: 'sidebar', name: 'Sidebar', about: 'A column down one side', flow: 'column', w: 3, h: 12 },
  { id: 'main', name: 'Main', about: 'Where the page’s own content goes', flow: 'column', w: 9, h: 12 },
] as const;
export type RegionKind = (typeof REGION_KINDS)[number]['id'];

/** What a text input is for. It decides the keyboard a phone shows, and hides a password. */
export const INPUT_TYPES = [
  { id: 'text', name: 'Plain text' },
  { id: 'email', name: 'Email address' },
  { id: 'password', name: 'Password' },
  { id: 'search', name: 'Search' },
  { id: 'phone', name: 'Phone number' },
  { id: 'url', name: 'Web address' },
  { id: 'long', name: 'Long text (several lines)' },
] as const;
export type InputType = (typeof INPUT_TYPES)[number]['id'];

export type PartField = 'label' | 'inputType' | 'placeholder' | 'leadsTo';

/**
 * The parts palette. `height` is how tall the part is drawn, in pixels: it is fixed per type so a
 * region's smallest height can be worked out from its parts (rowsNeeded). `fields` are the
 * properties that mean something for this type.
 */
export const PART_TYPES = [
  { id: 'text', name: 'Text input', label: 'Name', height: 56, fields: ['label', 'inputType', 'placeholder'] },
  { id: 'number', name: 'Number', label: 'Amount', height: 56, fields: ['label', 'placeholder'] },
  { id: 'date', name: 'Date', label: 'Date', height: 56, fields: ['label'] },
  { id: 'dropdown', name: 'Dropdown', label: 'Choose one', height: 56, fields: ['label', 'placeholder'] },
  { id: 'checkbox', name: 'Checkbox', label: 'Remember me', height: 30, fields: ['label'] },
  { id: 'toggle', name: 'Toggle', label: 'Notifications', height: 30, fields: ['label'] },
  { id: 'button', name: 'Button', label: 'Save', height: 38, fields: ['label', 'leadsTo'] },
  { id: 'menu', name: 'Menu item', label: 'Home', height: 32, fields: ['label', 'leadsTo'] },
  { id: 'table', name: 'Table', label: 'Table', height: 112, fields: ['label'] },
  { id: 'card', name: 'Card', label: 'Card', height: 88, fields: ['label'] },
  { id: 'picture', name: 'Picture', label: 'Picture', height: 100, fields: ['label'] },
] as const satisfies readonly { id: string; name: string; label: string; height: number; fields: readonly PartField[] }[];
export type PartType = (typeof PART_TYPES)[number]['id'];

export interface Part {
  id: string;
  type: PartType;
  /** The words on or beside it. */
  label: string;
  /** For a text input: what it is for (INPUT_TYPES). */
  inputType: InputType;
  /** The grey hint inside an empty input. */
  placeholder: string;
  /** For a button or menu item: the id of the page it opens when pressed. Empty when it leads nowhere. */
  leadsTo: string;
}

export interface Region {
  id: string;
  kind: RegionKind;
  name: string;
  /** Where it sits on the grid: column from the left (0 to 11) and row from the top. */
  x: number;
  y: number;
  /** How many columns wide (1 to 12) and how many rows tall. */
  w: number;
  h: number;
  /** True for a region that is on every page. Those live in the plan's `shared` list, not in a page. */
  shared: boolean;
  parts: Part[];
}

export interface PlanPage {
  id: string;
  name: string;
  /** This page's own regions. What the page shows is the plan's shared regions and then these (pageRegions). */
  regions: Region[];
}

export interface PlanData {
  version: 1;
  /** The regions that are on every page. Each has `shared: true`. */
  shared: Region[];
  pages: PlanPage[];
}

export const LIMITS = { pages: 20, regions: 12, parts: 40, text: 80, name: 60, rows: 200 } as const;

export const regionKind = (id: string) => REGION_KINDS.find((k) => k.id === id) ?? REGION_KINDS[2];
export const partType = (id: string) => PART_TYPES.find((t) => t.id === id) ?? PART_TYPES[0];
export const hasField = (type: PartType, field: PartField) => (partType(type).fields as readonly PartField[]).includes(field);

// Not crypto.randomUUID(): a browser only has that on https or localhost, and the dev app is
// often opened from the iPad over plain http.
export const newId = () => Math.random().toString(36).slice(2, 10) + Math.random().toString(36).slice(2, 6);

export const newPart = (type: PartType): Part => ({ id: newId(), type, label: partType(type).label, inputType: 'text', placeholder: '', leadsTo: '' });

// The drawn sizes these sums rely on are in eos.css (.eos-region-title, .eos-stack).
const TITLE = 36;
const PADDING = 8;
const PART_GAP = 6;
const EMPTY = 44;

/** The fewest grid rows a region can be and still show all its parts. */
export function rowsNeeded(region: Pick<Region, 'kind' | 'parts'>): number {
  const heights = region.parts.map((p) => partType(p.type).height);
  let inside = EMPTY;
  if (heights.length) {
    // A header lays its parts side by side, so it is as tall as its tallest part; the others stack them.
    inside = regionKind(region.kind).flow === 'row' ? Math.max(...heights) : heights.reduce((sum, h) => sum + h, 0) + PART_GAP * (heights.length - 1);
  }
  const pixels = TITLE + PADDING * 2 + inside;
  return Math.max(2, Math.ceil((pixels + GAP) / (ROW_HEIGHT + GAP)));
}

/**
 * Make room. Regions may never overlap, and none may float with empty rows above it.
 *
 * `firstId` is the region the person just dropped, resized or filled: it keeps the place it was
 * given, and the others give way. One that is in its way first tries to slide sideways along its
 * own row (so dropping the sidebar on the right slides the main area to the left: they swap), and
 * goes underneath only if there is no room beside. Then everything moves up to close any gap.
 *
 * `fixed` are regions that never give way to anything here: the shared regions, when one page is
 * being settled. Even the region just dropped goes around those.
 * The order of the list is kept; only x and y change.
 */
export function settle(regions: Region[], firstId?: string, fixed?: ReadonlySet<string>): Region[] {
  const placed: Region[] = [];
  const hits = (r: Region, x: number, y: number) => placed.some((p) => x < p.x + p.w && p.x < x + r.w && y < p.y + p.h && p.y < y + r.h);
  const byRow = (a: Region, b: Region) => a.y - b.y || a.x - b.x;
  // Who goes before whom when two start on the same row: fixed ones, then the one just dropped.
  const rank = (r: Region) => (fixed?.has(r.id) ? 0 : r.id === firstId ? 1 : 2);

  // 1. Fixed ones stay exactly where they are. Then the one just dropped, then the rest, top row
  //    first: each takes its place if it is free, else slides sideways, else goes underneath.
  const still = regions.filter((r) => fixed?.has(r.id));
  placed.push(...still);
  const first = regions.find((r) => r.id === firstId && !fixed?.has(r.id));
  const rest = regions.filter((r) => r !== first && !still.includes(r)).sort(byRow);
  for (const r of first ? [first, ...rest] : rest) {
    let { x, y } = r;
    if (hits(r, x, y)) {
      // Sideways first: the free column nearest to where it was.
      const free = Array.from({ length: COLUMNS - r.w + 1 }, (_, n) => n).filter((n) => !hits(r, n, y)).sort((a, b) => Math.abs(a - r.x) - Math.abs(b - r.x));
      if (free.length) x = free[0];
      else while (hits(r, x, y)) y++;
    }
    placed.push(x === r.x && y === r.y ? r : { ...r, x, y });
  }

  // 2. Close the gaps: top row first, each one moves up until something is in the way.
  const order = [...placed].sort((a, b) => a.y - b.y || rank(a) - rank(b) || a.x - b.x);
  placed.length = 0;
  for (const r of order) {
    let y = r.y;
    if (!fixed?.has(r.id)) while (y > 0 && !hits(r, r.x, y - 1)) y--;
    placed.push(y === r.y ? r : { ...r, y });
  }
  return regions.map((r) => placed.find((p) => p.id === r.id) ?? r);
}

/** No region may be shorter than its parts need. */
const tallEnough = (regions: Region[]) =>
  regions.map((r) => {
    const least = rowsNeeded(r);
    return r.h < least ? { ...r, h: least } : r;
  });

/** What one page shows: the shared regions, then its own. */
export const pageRegions = (plan: PlanData, page: PlanPage | undefined): Region[] => [...plan.shared, ...(page?.regions ?? [])];

/**
 * No part may lead to a page that isn't there, and only a part that CAN lead somewhere
 * (PART_TYPES' `leadsTo` field) may. A region with nothing to put right is given back as it was.
 *
 * A link to a deleted page becomes "nowhere", not a link to some other page: a menu item still
 * called "Settings" that quietly opened Home would be worse than one that does nothing. The board
 * shows it has no "→ Page" mark any more, and the person can point it somewhere new.
 */
function linksInOrder(regions: Region[], pages: readonly PlanPage[]): Region[] {
  const known = new Set(pages.map((p) => p.id));
  const right = (p: Part) => (!p.leadsTo ? '' : !hasField(p.type, 'leadsTo') ? '' : known.has(p.leadsTo) ? p.leadsTo : '');
  return regions.map((r) => (r.parts.every((p) => right(p) === p.leadsTo) ? r : { ...r, parts: r.parts.map((p) => (right(p) === p.leadsTo ? p : { ...p, leadsTo: right(p) })) }));
}

/**
 * Put a whole plan in order after any change. Links first: none may point at a page that is gone. The shared regions are settled among themselves
 * first: they are the frame, the same on every page. Then each page's own regions are fitted
 * around that frame. `firstId` is the region just dropped, resized or filled, on whichever
 * page it is.
 */
export function layoutPlan(plan: PlanData, firstId?: string): PlanData {
  const shared = settle(tallEnough(linksInOrder(plan.shared, plan.pages).map((r) => (r.shared ? r : { ...r, shared: true }))), firstId);
  const frame = new Set(shared.map((r) => r.id));
  const pages = plan.pages.map((page) => {
    const own = tallEnough(linksInOrder(page.regions, plan.pages).map((r) => (r.shared ? { ...r, shared: false } : r)));
    return { ...page, regions: settle([...shared, ...own], firstId, frame).filter((r) => !frame.has(r.id)) };
  });
  return { ...plan, shared, pages };
}

/**
 * Where a region would end up if it were given this place or size: the same sum layoutPlan does,
 * for the one page being looked at. The grid shows this while a region is held (RegionGrid.tsx).
 */
export function landingOf(regions: Region[], moved: Region): Region {
  const all = regions.map((r) => (r.id === moved.id ? moved : r));
  const sharedOnes = all.filter((r) => r.shared);
  const settled = moved.shared ? settle(sharedOnes, moved.id) : settle(all, moved.id, new Set(sharedOnes.map((r) => r.id)));
  return settled.find((r) => r.id === moved.id) ?? moved;
}

/** A new region of this kind, placed under everything already there. */
export function newRegion(kind: RegionKind, existing: readonly Region[]): Region {
  const k = regionKind(kind);
  const bottom = existing.reduce((low, r) => Math.max(low, r.y + r.h), 0);
  return { id: newId(), kind: k.id, name: k.name, x: 0, y: bottom, w: k.w, h: k.h, shared: false, parts: [] };
}

/**
 * What a brand-new plan starts with: the most common shape of an app. A bar across the top and a
 * sidebar down the left (a quarter of the width) are shared, so they are on every page; the first
 * page has a main area in the rest. Anything not wanted is one tap to remove.
 *
 * Each region is placed with four numbers on the 12-column grid:
 *   x = which column its left edge is on (0 is the far left, 11 the far right)
 *   y = which row its top edge is on (0 is the top)
 *   w = how many columns wide (x + w must not pass 12)
 *   h = how many rows tall (a row is 24 pixels)
 */
export function emptyPlan(): PlanData {
  const region = (kind: RegionKind, x: number, y: number, w: number, h: number, shared: boolean): Region => ({ id: newId(), kind, name: regionKind(kind).name, x, y, w, h, shared, parts: [] });
  return layoutPlan({
    version: 1,
    shared: [region('header', 0, 0, 12, 3, true), region('sidebar', 0, 3, 3, 14, true)],
    pages: [{ id: newId(), name: 'Page 1', regions: [region('main', 3, 3, 9, 14, false)] }],
  });
}

/** A new, empty page for a plan: a main area, which settles into the room the shared regions leave. */
export function newPage(plan: PlanData): PlanPage {
  const taken = new Set(plan.pages.map((p) => p.name));
  let n = plan.pages.length + 1;
  while (taken.has(`Page ${n}`)) n++;
  return { id: newId(), name: `Page ${n}`, regions: [{ ...newRegion('main', []), x: COLUMNS - regionKind('main').w }] };
}

const text = (value: unknown, limit: number, fallback = '') => (typeof value === 'string' ? value.replace(/\s+/g, ' ').trim().slice(0, limit) : fallback);
const whole = (value: unknown, min: number, max: number, fallback: number) => {
  const n = typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : fallback;
  return Math.min(max, Math.max(min, n));
};
const list = (value: unknown, limit: number): Record<string, unknown>[] =>
  (Array.isArray(value) ? value : []).filter((v): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v)).slice(0, limit);

/**
 * Whatever comes in, a well-formed plan comes out: unknown part types are dropped, numbers are
 * kept on the grid, regions that overlap are moved apart (layoutPlan), text is trimmed, ids are
 * unique, a link to a page that isn't there is dropped. The server runs everything through this before storing it, so a plan read back can be
 * trusted by the page (and later by a Flicker). A plan saved before there were shared regions
 * (step 1) has none: it comes out with an empty `shared` list.
 */
export function cleanPlan(input: unknown): PlanData {
  const source = input !== null && typeof input === 'object' ? (input as { pages?: unknown; shared?: unknown }) : {};
  const seen = new Set<string>();
  const id = (value: unknown) => {
    let found = typeof value === 'string' && /^[\w-]{1,40}$/.test(value) ? value : newId();
    while (seen.has(found)) found = newId();
    seen.add(found);
    return found;
  };
  const region = (r: Record<string, unknown>, shared: boolean): Region => {
    const kind = regionKind(String(r.kind));
    const parts = list(r.parts, LIMITS.parts)
      .filter((p) => PART_TYPES.some((t) => t.id === p.type))
      .map((p): Part => ({
        id: id(p.id),
        type: p.type as PartType,
        label: text(p.label, LIMITS.text),
        inputType: INPUT_TYPES.some((t) => t.id === p.inputType) ? (p.inputType as InputType) : 'text',
        placeholder: text(p.placeholder, LIMITS.text),
        // Kept as written for now: whether that page exists is checked at the end (layoutPlan).
        leadsTo: typeof p.leadsTo === 'string' && /^[\w-]{1,40}$/.test(p.leadsTo) ? p.leadsTo : '',
      }));
    const w = whole(r.w, 1, COLUMNS, kind.w);
    return {
      id: id(r.id),
      kind: kind.id,
      name: text(r.name, LIMITS.name) || kind.name,
      x: whole(r.x, 0, COLUMNS - w, 0),
      y: whole(r.y, 0, LIMITS.rows, 0),
      w,
      h: whole(r.h, rowsNeeded({ kind: kind.id, parts }), LIMITS.rows, kind.h),
      shared,
      parts,
    };
  };
  const shared = list(source.shared, LIMITS.regions).map((r) => region(r, true));
  // A page shows the shared regions and its own, and LIMITS.regions is for the two together.
  const pages = list(source.pages, LIMITS.pages).map((page, n): PlanPage => ({
    id: id(page.id),
    name: text(page.name, LIMITS.name) || `Page ${n + 1}`,
    regions: list(page.regions, LIMITS.regions - shared.length).map((r) => region(r, false)),
  }));
  return layoutPlan({ version: 1, shared, pages: pages.length ? pages : [{ id: id(null), name: 'Page 1', regions: [] }] });
}

/** How much is in a plan, for a one-line description of it. */
export function planCounts(plan: PlanData): { pages: number; regions: number; shared: number; parts: number; links: number } {
  const regions = [...plan.shared, ...plan.pages.flatMap((p) => p.regions)];
  const parts = regions.flatMap((r) => r.parts);
  return { pages: plan.pages.length, regions: regions.length, shared: plan.shared.length, parts: parts.length, links: parts.filter((p) => p.leadsTo).length };
}
