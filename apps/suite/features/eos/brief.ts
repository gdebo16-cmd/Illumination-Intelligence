// features/eos/brief.ts - the "build this" brief: a plan written out as instructions for a coder.
//
// buildBrief() takes a plan and gives back a document (Markdown text) that someone who has never
// seen the drawing board can build the app from: a person, a Coder Flicker, or a coding
// assistant outside the suite. It says what every page holds, in reading order, what leads where,
// what the app takes in, and (just as important) what the plan does NOT decide.
//
// Like the preview (preview.ts), the direction is one way: the brief is written FROM the plan
// and never read back into it. No model writes it: the same plan always gives the same brief,
// and nothing in it is made up.

import { COLUMNS, hasField, INPUT_TYPES, pageRegions, partType, regionKind, ROW_HEIGHT, GAP, type Part, type PlanData, type Region } from './config';

const quote = (text: string, fallback: string) => `“${text.trim() || fallback}”`;

/** Where a region sits, in words a coder can turn into a layout. */
function placeOf(r: Region): string {
  const columns = r.w === COLUMNS ? 'the full width' : `columns ${r.x + 1} to ${r.x + r.w} of ${COLUMNS} (${Math.round((r.w / COLUMNS) * 100)}% of the width, ${r.x === 0 ? 'against the left edge' : r.x + r.w === COLUMNS ? 'against the right edge' : 'in the middle'})`;
  return `${columns}; starts at row ${r.y + 1}, ${r.h} rows tall (about ${r.h * (ROW_HEIGHT + GAP) - GAP} pixels)`;
}

/** Top row first, and left to right within a row: the order a person reads the page in. */
const inReadingOrder = (regions: Region[]) => [...regions].sort((a, b) => a.y - b.y || a.x - b.x);

export function buildBrief(name: string, plan: PlanData): string {
  const title = name.trim() || 'Untitled plan';
  const pages = plan.pages;
  const pageName = (id: string) => quote(pages.find((p) => p.id === id)?.name ?? '', 'Untitled page');

  const partLine = (p: Part): string => {
    const type = partType(p.type);
    let line = `${type.name} ${quote(p.label, 'no label')}`;
    if (hasField(p.type, 'inputType')) line += `, for: ${(INPUT_TYPES.find((t) => t.id === p.inputType) ?? INPUT_TYPES[0]).name.toLowerCase()}`;
    if (p.placeholder) line += `, hint when empty: ${quote(p.placeholder, '')}`;
    if (hasField(p.type, 'leadsTo')) line += p.leadsTo ? `. Pressing it opens the page ${pageName(p.leadsTo)}` : '. **Leads nowhere yet** (see "Not decided")';
    return line;
  };
  const regionBlock = (r: Region): string[] => {
    const kind = regionKind(r.kind);
    const flow = kind.flow === 'row' ? 'side by side, left to right' : 'stacked, top to bottom';
    return [
      `### ${r.name} (${kind.name.toLowerCase()})`,
      '',
      `- Where: ${placeOf(r)}.`,
      r.parts.length ? `- Holds ${r.parts.length} part${r.parts.length === 1 ? '' : 's'}, ${flow}:` : '- Empty in the plan: leave room for it, with nothing in it yet.',
      ...r.parts.map((p, n) => `  ${n + 1}. ${partLine(p)}`),
      '',
    ];
  };

  // Everything that leads somewhere, and everything that could but does not.
  const everyPart = [
    ...plan.shared.flatMap((r) => r.parts.map((part) => ({ part, region: r, from: 'every page' }))),
    ...pages.flatMap((pg) => pg.regions.flatMap((r) => r.parts.map((part) => ({ part, region: r, from: `the page ${quote(pg.name, 'Untitled page')}` })))),
  ];
  const links = everyPart.filter((e) => e.part.leadsTo);
  const loose = everyPart.filter((e) => !e.part.leadsTo && hasField(e.part.type, 'leadsTo'));
  const reached = new Set(links.map((e) => e.part.leadsTo));
  const unreached = pages.filter((p, n) => n > 0 && !reached.has(p.id));
  const inputs = everyPart.filter((e) => ['text', 'number', 'date', 'dropdown', 'checkbox', 'toggle'].includes(e.part.type));
  const has = (type: string) => everyPart.some((e) => e.part.type === type);

  const undecided = [
    loose.length ? `What these do when pressed (the plan gives them no page to open): ${loose.map((e) => `${quote(e.part.label, 'no label')} (${e.region.name}, on ${e.from})`).join('; ')}.` : '',
    unreached.length ? `How a person gets to ${unreached.map((p) => quote(p.name, 'Untitled page')).join(', ')}: nothing in the plan leads there.` : '',
    has('dropdown') ? 'The choices inside each dropdown.' : '',
    has('table') ? 'Each table’s columns, and where its rows come from.' : '',
    has('card') ? 'What each card shows.' : '',
    has('picture') ? 'Which picture goes in each picture space.' : '',
    inputs.length ? 'What happens to what is typed in: where it is saved, and which inputs must be filled.' : '',
    'Colours, fonts and spacing. The plan is a layout, not a design.',
    'How the layout changes on a narrow phone screen. The plan is drawn for a wide one.',
  ].filter(Boolean);

  const lines: (string | null)[] = [
    `# Build brief: ${title}`,
    '',
    `Written by Eos (the drawing board in Lumen) from the plan ${quote(title, '')}, on ${new Date().toISOString().slice(0, 10)}. The plan is the source of truth: if this brief and the plan ever differ, a fresh brief from the plan wins.`,
    '',
    '## What to build',
    '',
    `An app with ${pages.length} page${pages.length === 1 ? '' : 's'}: ${pages.map((p) => quote(p.name, 'Untitled page')).join(', ')}. It opens on ${quote(pages[0]?.name ?? '', 'Untitled page')}.`,
    plan.shared.length
      ? `${plan.shared.length} region${plan.shared.length === 1 ? ' is' : 's are'} the same on every page (the frame): ${plan.shared.map((r) => r.name).join(', ')}. Build ${plan.shared.length === 1 ? 'it' : 'each'} once and reuse it; do not copy it into each page.`
      : 'No region is shared between pages: each page stands alone.',
    '',
    '## How to read the layout',
    '',
    `Every page is laid out on a grid ${COLUMNS} columns wide. Each region below gives the columns it covers and the row it starts on. Widths and the order of things are what matter; heights are a guide (a row is ${ROW_HEIGHT} pixels, with ${GAP} pixels between regions), and a region should grow if what it holds needs more room. A header lays its parts side by side; a sidebar or main area stacks them.`,
    '',
    '## On every page (the frame)',
    '',
    ...(plan.shared.length ? inReadingOrder(plan.shared).flatMap(regionBlock) : ['Nothing.', '']),
    ...pages.flatMap((pg, n) => [
      `## Page ${n + 1}: ${pg.name.trim() || 'Untitled page'}`,
      '',
      plan.shared.length ? `Shows the frame above, and ${pg.regions.length ? 'these regions of its own, fitted around it' : 'nothing of its own yet'}. Seen whole, top to bottom: ${inReadingOrder(pageRegions(plan, pg)).map((r) => r.name).join(', ')}.` : pg.regions.length ? 'Its regions:' : 'Empty in the plan.',
      '',
      ...inReadingOrder(pg.regions).flatMap(regionBlock),
    ]),
    '## Getting around',
    '',
    ...(links.length ? links.map((e) => `- ${partType(e.part.type).name} ${quote(e.part.label, 'no label')} (in ${e.region.name}, on ${e.from}) opens ${pageName(e.part.leadsTo)}.`) : ['- Nothing in the plan leads from one page to another yet.']),
    '- A menu item that leads to the page being shown should look picked.',
    '',
    '## What the app takes in',
    '',
    ...(inputs.length ? inputs.map((e) => `- ${partLine(e.part)} (in ${e.region.name}, on ${e.from})`) : ['- Nothing: the plan has no inputs.']),
    '',
    '## Not decided by the plan',
    '',
    'The plan says nothing about these. Ask the person who drew it, or choose something plain and say what you chose. Do not quietly invent features.',
    '',
    ...undecided.map((u) => `- ${u}`),
    '',
    '## A good order to build in',
    '',
    `1. The frame: ${plan.shared.length ? plan.shared.map((r) => r.name).join(', ') : 'none here, so start with the first page'}.`,
    `2. The ${pages.length} page${pages.length === 1 ? '' : 's'}, empty, and a way to switch between them.`,
    '3. Each page’s regions and parts, in the order written above.',
    '4. The links under "Getting around".',
    '5. Whatever was settled from "Not decided".',
    '',
    '## It is done when',
    '',
    `- Every page listed above exists, and the app opens on ${quote(pages[0]?.name ?? '', 'Untitled page')}.`,
    plan.shared.length ? '- The frame is identical on every page, and is written once.' : null,
    '- Every part listed is on its page, in its region, in the order given, with the label given.',
    '- Every text input has the input type given (so a phone shows the right keyboard, and a password is hidden).',
    links.length ? '- Every link under "Getting around" opens the page it names.' : null,
    '- Nothing is on a page that the plan does not show, apart from what was agreed under "Not decided".',
    '',
  ];
  // A null is a line that a condition left out.
  return lines.filter((line): line is string => line !== null).join('\n');
}
