// features/eos/changes.ts - how a Flicker reads a plan and changes it.
//
// A person changes a plan by dragging and typing on the board (components/Eos.tsx). A Flicker
// cannot drag, so it sends a LIST OF CHANGES, each one small and named: "add_page", "add_part",
// "change_region"... applyChanges() carries them out on a copy of the plan, in order.
//
//   - All or nothing: if any change cannot be done, an error says which one and why, and the
//     plan is left exactly as it was. So a half-finished plan is never stored.
//   - A page or region can be named by its id OR by its name, so a Flicker can add a page and,
//     in the same list, put things on it and link a button to it, without knowing the new ids.
//   - The result still passes cleanPlan() (config.ts), the one gate everything passes before it
//     is stored. Nothing here is trusted to produce a well-formed plan by itself.
//
// describePlan() is the other half: the plan written out as plain lines, with every id, for the
// model to read. Nothing here touches the database: features/eos/server/capabilities.ts does that.

import {
  cleanPlan,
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
  REGION_KINDS,
  type InputType,
  type Part,
  type PartType,
  type PlanData,
  type PlanPage,
  type Region,
  type RegionKind,
} from './config';

/** The most changes one list may hold. */
export const MOST_CHANGES = 40;

export const CHANGE_KINDS = ['add_page', 'rename_page', 'remove_page', 'add_region', 'change_region', 'remove_region', 'add_part', 'change_part', 'move_part', 'remove_part'] as const;

type Args = Record<string, unknown>;
/** A region and where it is kept: on one page, or (page null) in the plan's shared list. */
interface Found {
  region: Region;
  page: PlanPage | null;
}

const word = (v: unknown) => (typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '');
const same = (a: string, b: string) => a.trim().toLowerCase() === b.trim().toLowerCase();
const given = (v: unknown) => v !== undefined && v !== null && v !== '';
/** A whole number kept between two ends. Models sometimes send "3" for 3, so text that is a number counts. */
const whole = (v: unknown, min: number, max: number): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN;
  return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : undefined;
};
const yes = (v: unknown) => v === true || v === 'true' || v === 'yes';

/**
 * Carry out a list of changes on a plan. Gives back the changed plan (already through cleanPlan)
 * and one line per change saying what was done. Throws, changing nothing, if a change can't be done.
 */
export function applyChanges(plan: PlanData, changes: unknown): { data: PlanData; done: string[] } {
  const list = Array.isArray(changes) ? changes : [];
  if (!list.length) throw new Error('Give "changes": a list with at least one change, e.g. [{"do": "add_page", "name": "Settings"}].');
  if (list.length > MOST_CHANGES) throw new Error(`That is ${list.length} changes. Send at most ${MOST_CHANGES} at a time.`);

  // A copy to work on: the plan handed in is never touched.
  const d = structuredClone(plan) as PlanData;
  const done: string[] = [];
  // The region changed last keeps its place when regions make room for each other (settle in config.ts).
  let lastRegion: string | undefined;

  const everywhere = (): Found[] => [...d.shared.map((region) => ({ region, page: null })), ...d.pages.flatMap((page) => page.regions.map((region) => ({ region, page })))];
  const where = (f: Found) => (f.page ? `on the page “${f.page.name}”` : 'on every page');

  const findPage = (ref: unknown): PlanPage => {
    const want = word(ref);
    if (!want) throw new Error('say which page: give "page" (its id or its name).');
    const found = d.pages.find((p) => p.id === want) ?? d.pages.find((p) => same(p.name, want));
    if (!found) throw new Error(`there is no page “${want}”. The pages are: ${d.pages.map((p) => `“${p.name}”`).join(', ')}.`);
    return found;
  };
  /** The page a new or un-shared region goes on: the one named, or the only one there is. */
  const pageFor = (ref: unknown): PlanPage => {
    if (given(ref)) return findPage(ref);
    if (d.pages.length === 1) return d.pages[0];
    throw new Error(`the plan has ${d.pages.length} pages, so say which one: give "page".`);
  };
  const findRegion = (ref: unknown, pageRef?: unknown): Found => {
    const want = word(ref);
    if (!want) throw new Error('say which region: give "region" (its id or its name).');
    let pool = everywhere();
    const byId = pool.find((f) => f.region.id === want);
    if (byId) return byId;
    if (given(pageRef)) {
      const page = findPage(pageRef);
      pool = pool.filter((f) => !f.page || f.page === page);
    }
    // By its name first; "main", "sidebar" or "header" also finds a region of that kind.
    let found = pool.filter((f) => same(f.region.name, want));
    if (!found.length) found = pool.filter((f) => same(f.region.kind, want));
    if (found.length === 1) return found[0];
    if (!found.length) throw new Error(`there is no region “${want}”. The regions are: ${pool.map((f) => `“${f.region.name}” (${where(f)})`).join(', ') || 'none'}.`);
    throw new Error(`more than one region is called “${want}”: ${found.map((f) => `${f.region.id} (${where(f)})`).join(', ')}. Give its id, or give "page" as well.`);
  };
  const findPart = (ref: unknown, a: Args): { part: Part; home: Found } => {
    const want = word(ref);
    if (!want) throw new Error('say which part: give "part" (its id, or its label).');
    for (const home of everywhere()) {
      const part = home.region.parts.find((p) => p.id === want);
      if (part) return { part, home };
    }
    const pool = given(a.region) ? [findRegion(a.region, a.page)] : everywhere();
    const found = pool.flatMap((home) => home.region.parts.filter((p) => same(p.label, want)).map((part) => ({ part, home })));
    if (found.length === 1) return found[0];
    if (!found.length) throw new Error(`there is no part “${want}”. Use read_plan to see every part and its id.`);
    throw new Error(`more than one part is labelled “${want}”: ${found.map((f) => `${f.part.id} (in “${f.home.region.name}”, ${where(f.home)})`).join(', ')}. Give its id.`);
  };

  /** Set the properties of a part that were given. Used when adding and when changing. */
  const fillPart = (part: Part, a: Args) => {
    if (typeof a.label === 'string') part.label = a.label;
    if (typeof a.placeholder === 'string') part.placeholder = a.placeholder;
    if (given(a.input_type)) {
      const type = INPUT_TYPES.find((t) => same(t.id, word(a.input_type)));
      if (!type) throw new Error(`“${word(a.input_type)}” is not an input type. They are: ${INPUT_TYPES.map((t) => t.id).join(', ')}.`);
      if (!hasField(part.type, 'inputType')) throw new Error('only a part of type "text" has an input type.');
      part.inputType = type.id as InputType;
    }
    if (a.leads_to !== undefined) {
      const to = word(a.leads_to);
      if (!to || same(to, 'nowhere') || same(to, 'none')) part.leadsTo = '';
      else if (!hasField(part.type, 'leadsTo')) throw new Error('only a "button" or a "menu" part can lead to a page.');
      else part.leadsTo = findPage(to).id;
    }
  };
  /** Set the place and size that were given. Kept on the grid here; cleanPlan checks again. */
  const placeRegion = (r: Region, a: Args) => {
    r.w = whole(a.w, 1, COLUMNS) ?? r.w;
    r.h = whole(a.h, 2, LIMITS.rows) ?? r.h;
    r.x = Math.min(COLUMNS - r.w, whole(a.x, 0, COLUMNS - 1) ?? r.x);
    r.y = whole(a.y, 0, LIMITS.rows) ?? r.y;
  };
  const kindOf = (v: unknown): RegionKind => {
    const kind = REGION_KINDS.find((k) => same(k.id, word(v)));
    if (!kind) throw new Error(`"kind" must be one of: ${REGION_KINDS.map((k) => k.id).join(', ')}.`);
    return kind.id;
  };
  /** Take a region out of wherever it is kept. */
  const lift = (f: Found) => {
    if (f.page) f.page.regions = f.page.regions.filter((r) => r !== f.region);
    else d.shared = d.shared.filter((r) => r !== f.region);
  };
  /** Nothing may grow past the plan's limits. cleanPlan would cut the extra off silently; this says so instead. */
  const withinLimits = () => {
    if (d.pages.length > LIMITS.pages) throw new Error(`a plan holds at most ${LIMITS.pages} pages.`);
    const fullest = d.pages.reduce((most, p) => Math.max(most, p.regions.length), 0);
    if (d.shared.length + fullest > LIMITS.regions) throw new Error(`a page shows at most ${LIMITS.regions} regions, counting the ones that are on every page.`);
    const crowded = everywhere().find((f) => f.region.parts.length > LIMITS.parts);
    if (crowded) throw new Error(`the region “${crowded.region.name}” would hold more than ${LIMITS.parts} parts.`);
  };

  /**
   * Two pages with one name could not be told apart by name, by a Flicker or by the person reading
   * the tabs. A model asked for "a Recipes page" tends to rename Page 1 to it AND add it.
   */
  const nameFree = (name: string, except?: PlanPage) => {
    if (d.pages.some((p) => p !== except && same(p.name, name))) throw new Error(`there is already a page called “${name}”. Use that page, or give this one another name.`);
  };

  const one = (a: Args): string => {
    switch (word(a.do)) {
      case 'add_page': {
        const page = newPage(d);
        if (word(a.name)) nameFree(word(a.name));
        if (word(a.name)) page.name = word(a.name);
        d.pages.push(page);
        return `Added the page “${page.name}”, with an empty main area called “${page.regions[0].name}”.`;
      }
      case 'rename_page': {
        const page = findPage(a.page);
        if (!word(a.name)) throw new Error('give the new "name".');
        nameFree(word(a.name), page);
        const old = page.name;
        page.name = word(a.name);
        return `Renamed the page “${old}” to “${page.name}”.`;
      }
      case 'remove_page': {
        const page = findPage(a.page);
        if (d.pages.length < 2) throw new Error('a plan keeps at least one page.');
        d.pages = d.pages.filter((p) => p !== page);
        return `Removed the page “${page.name}” and the ${page.regions.length} region(s) that were only on it. Anything that led to it now leads nowhere.`;
      }
      case 'add_region': {
        const kind = kindOf(a.kind);
        const shared = yes(a.every_page);
        const page = shared ? null : pageFor(a.page);
        const region = newRegion(kind, page ? pageRegions(d, page) : d.shared);
        if (word(a.name)) region.name = word(a.name);
        region.shared = shared;
        placeRegion(region, a);
        if (page) page.regions.push(region);
        else d.shared.push(region);
        lastRegion = region.id;
        return `Added the ${kind} region “${region.name}” ${where({ region, page })}.`;
      }
      case 'change_region': {
        const found = findRegion(a.region, a.page);
        const { region } = found;
        if (word(a.name)) region.name = word(a.name);
        if (given(a.kind)) region.kind = kindOf(a.kind);
        placeRegion(region, a);
        let home = found;
        if (a.every_page !== undefined && yes(a.every_page) !== region.shared) {
          // "On every page" is where a region is KEPT: the plan's shared list, or one page's own.
          const to = region.shared ? pageFor(a.page) : null;
          lift(found);
          region.shared = !to;
          if (to) to.regions.push(region);
          else d.shared.push(region);
          home = { region, page: to };
        }
        lastRegion = region.id;
        return `Changed the region “${region.name}” (${where(home)}).`;
      }
      case 'remove_region': {
        const found = findRegion(a.region, a.page);
        lift(found);
        return `Removed the region “${found.region.name}” (it was ${where(found)}) and the ${found.region.parts.length} part(s) in it.`;
      }
      case 'add_part': {
        // By its id; its name on the palette ("Text input", "Menu item") is understood too.
        const type = PART_TYPES.find((t) => same(t.id, word(a.type))) ?? PART_TYPES.find((t) => same(t.name, word(a.type).replace(/[_-]+/g, ' ')));
        if (!type) throw new Error(`“${word(a.type)}” is not a part type. "type" must be one of: ${PART_TYPES.map((t) => t.id).join(', ')}. (A search box is type "text" with input_type "search".)`);
        const home = findRegion(a.region, a.page);
        const part = newPart(type.id as PartType);
        fillPart(part, a);
        const at = (whole(a.position, 1, LIMITS.parts) ?? home.region.parts.length + 1) - 1;
        home.region.parts.splice(at, 0, part);
        lastRegion = home.region.id;
        return `Added the ${type.id} “${part.label}” to “${home.region.name}” (${where(home)}).`;
      }
      case 'change_part': {
        const { part, home } = findPart(a.part, a);
        fillPart(part, a);
        return `Changed the ${part.type} “${part.label}” in “${home.region.name}”.`;
      }
      case 'move_part': {
        const { part, home } = findPart(a.part, {});
        const to = given(a.region) ? findRegion(a.region, a.page) : home;
        home.region.parts = home.region.parts.filter((p) => p !== part);
        const at = (whole(a.position, 1, LIMITS.parts) ?? to.region.parts.length + 1) - 1;
        to.region.parts.splice(at, 0, part);
        lastRegion = to.region.id;
        return `Moved the ${part.type} “${part.label}” to place ${Math.min(at, to.region.parts.length - 1) + 1} in “${to.region.name}” (${where(to)}).`;
      }
      case 'remove_part': {
        const { part, home } = findPart(a.part, a);
        home.region.parts = home.region.parts.filter((p) => p !== part);
        return `Removed the ${part.type} “${part.label}” from “${home.region.name}”.`;
      }
      default:
        throw new Error(`"do" must be one of: ${CHANGE_KINDS.join(', ')}.`);
    }
  };

  list.forEach((change, n) => {
    const a = (change !== null && typeof change === 'object' && !Array.isArray(change) ? change : {}) as Args;
    try {
      done.push(one(a));
      withinLimits();
    } catch (err) {
      throw new Error(`Change ${n + 1}${word(a.do) ? ` (${word(a.do)})` : ''} can’t be done: ${(err as Error).message} Nothing was changed. Fix it and send the whole list again.`);
    }
  });

  // Regions make room for each other, the one changed last keeping its place; then the gate.
  return { data: cleanPlan(layoutPlan(d, lastRegion)), done };
}

/** A plan as plain lines for a model to read: every page, region and part, each with its id. */
export function describePlan(name: string, id: string, plan: PlanData): string {
  const pageName = (pageId: string) => plan.pages.find((p) => p.id === pageId)?.name ?? '';
  const part = (p: Part) =>
    `    part ${p.id}: ${p.type} “${p.label}”` +
    (hasField(p.type, 'inputType') ? `, input type ${p.inputType}` : '') +
    (p.placeholder ? `, placeholder “${p.placeholder}”` : '') +
    (p.leadsTo ? `, leads to the page “${pageName(p.leadsTo)}”` : hasField(p.type, 'leadsTo') ? ', leads nowhere' : '');
  const region = (r: Region) => [`  region ${r.id}: “${r.name}” (${r.kind}) at x ${r.x}, y ${r.y}, w ${r.w}, h ${r.h}`, ...(r.parts.length ? r.parts.map(part) : ['    (no parts yet)'])];
  return [
    `Plan “${name}” (id ${id}): ${plan.pages.length} page(s). Regions sit on a grid ${COLUMNS} columns wide; x and w count columns, y and h count rows.`,
    `On every page (${plan.shared.length} shared region(s)):`,
    ...(plan.shared.length ? plan.shared.flatMap(region) : ['  (none)']),
    ...plan.pages.flatMap((p) => [`Page “${p.name}” (id ${p.id}), its own regions:`, ...(p.regions.length ? p.regions.flatMap(region) : ['  (none)'])]),
  ].join('\n');
}
