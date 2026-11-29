// features/eos/preview.ts - the clickable preview: a whole plan written out as ONE React component.
//
// previewCode() takes a plan and gives back text: the source of a component that draws every page
// with inputs you can type in, and buttons and menu items that open the page they lead to. That
// text is shown as a React artifact (the same sandboxed frame a Flicker's components run in,
// core/chat/documents.tsx). It imports only `react`, so it runs from this PC, with no internet.
//
// The direction is one way: code is written FROM the plan, never read back into it
// (docs/twilight/twilight-plan.md, step B6). Changing the code changes nothing in the plan; the
// next preview is written afresh.
//
// The component is the same every time. Only the two lines at its top differ: the plan (as data)
// and the page to start on.

import type { PlanData, Region } from './config';

/** Only what the preview draws: no part ids, no `shared` flags. */
const slim = (regions: Region[]) =>
  regions.map((r) => ({
    id: r.id,
    kind: r.kind,
    name: r.name,
    x: r.x,
    y: r.y,
    w: r.w,
    h: r.h,
    parts: r.parts.map((p) => ({ id: p.id, type: p.type, label: p.label, inputType: p.inputType, placeholder: p.placeholder, leadsTo: p.leadsTo })),
  }));

/** The source of a React component that is a clickable preview of this plan. */
export function previewCode(name: string, plan: PlanData, startPageId?: string): string {
  const data = {
    name: name || 'Untitled plan',
    shared: slim(plan.shared),
    pages: plan.pages.map((p) => ({ id: p.id, name: p.name || 'Untitled page', regions: slim(p.regions) })),
  };
  const start = plan.pages.some((p) => p.id === startPageId) ? startPageId : plan.pages[0]?.id ?? '';
  return `// A clickable preview of the plan "${data.name.replace(/[\r\n]+/g, ' ')}".
// Eos wrote this from the plan. Changing it here does not change the plan.
import { useState } from 'react';

const PLAN = ${JSON.stringify(data, null, 2)};
const START = ${JSON.stringify(start)};
${COMPONENT}`;
}

// Everything below PLAN and START. Written with plain strings inside (no backticks), so it can
// sit in this one template.
const COMPONENT = String.raw`
const INPUT_KIND = { text: 'text', email: 'email', password: 'password', search: 'search', phone: 'tel', url: 'url' };
const FIELD = 'w-full rounded-md border border-slate-300 bg-white px-3 py-2 text-sm text-slate-900 outline-none focus:border-indigo-500';
const hasPage = (id) => PLAN.pages.some((p) => p.id === id);
// In a header, parts sit side by side: these kinds share the room that is left, the others keep their own width.
const WIDE = ['text', 'number', 'date', 'dropdown', 'table', 'card', 'picture'];

function Labelled({ label, children }) {
  return (
    <label className="block text-sm">
      {label && <span className="mb-1 block text-xs font-medium text-slate-600">{label}</span>}
      {children}
    </label>
  );
}

function Part({ part, pageId, go }) {
  const [on, setOn] = useState(false);
  const leads = hasPage(part.leadsTo) ? part.leadsTo : '';
  const press = leads ? () => go(leads) : undefined;
  switch (part.type) {
    case 'text':
      return (
        <Labelled label={part.label}>
          {part.inputType === 'long'
            ? <textarea className={FIELD} rows={3} placeholder={part.placeholder} />
            : <input className={FIELD} type={INPUT_KIND[part.inputType] || 'text'} placeholder={part.placeholder} />}
        </Labelled>
      );
    case 'number':
      return <Labelled label={part.label}><input className={FIELD} type="number" placeholder={part.placeholder || '0'} /></Labelled>;
    case 'date':
      return <Labelled label={part.label}><input className={FIELD} type="date" /></Labelled>;
    case 'dropdown':
      return (
        <Labelled label={part.label}>
          <select className={FIELD} defaultValue="">
            <option value="" disabled>{part.placeholder || 'Select…'}</option>
            <option>First choice</option>
            <option>Second choice</option>
            <option>Third choice</option>
          </select>
        </Labelled>
      );
    case 'checkbox':
      return (
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" className="h-4 w-4 accent-indigo-600" checked={on} onChange={(e) => setOn(e.target.checked)} />
          {part.label}
        </label>
      );
    case 'toggle':
      return (
        <label className="flex cursor-pointer items-center justify-between gap-3 text-sm">
          {part.label}
          <button type="button" role="switch" aria-checked={on} onClick={() => setOn(!on)}
            className={'relative h-5 w-9 flex-none rounded-full transition-colors ' + (on ? 'bg-indigo-600' : 'bg-slate-300')}>
            <span className={'absolute top-0.5 h-4 w-4 rounded-full bg-white transition-all ' + (on ? 'left-4' : 'left-0.5')} />
          </button>
        </label>
      );
    case 'button':
      return (
        <button type="button" onClick={press} title={leads ? undefined : 'This button leads nowhere yet'}
          className="rounded-md bg-indigo-600 px-4 py-2 text-sm font-semibold text-white hover:bg-indigo-500 active:bg-indigo-700">
          {part.label || 'Button'}
        </button>
      );
    case 'menu': {
      const here = leads && leads === pageId;
      return (
        <button type="button" onClick={press} aria-current={here ? 'page' : undefined}
          className={'block w-full rounded-md px-3 py-1.5 text-left text-sm ' + (here ? 'bg-indigo-100 font-semibold text-indigo-800' : 'text-slate-700 hover:bg-slate-100')}>
          {part.label || 'Menu item'}
        </button>
      );
    }
    case 'table':
      return (
        <div>
          {part.label && <div className="mb-1 text-xs font-medium text-slate-600">{part.label}</div>}
          <table className="w-full border-collapse overflow-hidden rounded-md border border-slate-200 text-sm">
            <thead><tr className="bg-slate-100 text-left">{['Name', 'Detail', 'When'].map((h) => <th key={h} className="border-b border-slate-200 px-3 py-1.5 font-medium">{h}</th>)}</tr></thead>
            <tbody>{[1, 2, 3].map((n) => <tr key={n}>{[1, 2, 3].map((c) => <td key={c} className="border-b border-slate-100 px-3 py-1.5 text-slate-400">…</td>)}</tr>)}</tbody>
          </table>
        </div>
      );
    case 'card':
      return (
        <div className="rounded-lg border border-slate-200 bg-white p-3 shadow-sm">
          <div className="text-sm font-semibold">{part.label || 'Card'}</div>
          <div className="mt-2 h-2 w-3/4 rounded bg-slate-200" />
          <div className="mt-1.5 h-2 w-1/2 rounded bg-slate-200" />
        </div>
      );
    case 'picture':
      return (
        <div className="flex h-24 items-end rounded-md border border-dashed border-slate-300 bg-slate-100 p-2 text-xs text-slate-500">
          {part.label || 'Picture'}
        </div>
      );
    default:
      return null;
  }
}

export default function App() {
  const [pageId, setPageId] = useState(START);
  const page = PLAN.pages.find((p) => p.id === pageId) || PLAN.pages[0];
  const regions = PLAN.shared.concat(page ? page.regions : []);
  return (
    <div className="min-h-screen bg-slate-200 text-slate-900">
      {/* Not part of the plan: says what this is, and reaches every page, linked to or not. */}
      <div className="flex flex-wrap items-center gap-2 bg-slate-800 px-3 py-1.5 text-xs text-slate-200">
        <span className="font-semibold">Preview: {PLAN.name}</span>
        <span className="opacity-60">Page</span>
        {PLAN.pages.map((p) => (
          <button key={p.id} type="button" onClick={() => setPageId(p.id)}
            className={'rounded px-2 py-0.5 ' + (page && p.id === page.id ? 'bg-white text-slate-900' : 'bg-slate-700 hover:bg-slate-600')}>
            {p.name}
          </button>
        ))}
      </div>
      {/* The same 12 columns and 24 pixel rows as the drawing board. A row grows if what is in it needs more. */}
      <div className="p-2" style={{ display: 'grid', gridTemplateColumns: 'repeat(12, minmax(0, 1fr))', gridAutoRows: 'minmax(24px, auto)', gap: 8 }}>
        {regions.map((r) => (
          <section key={r.id} aria-label={r.name}
            className={'min-w-0 rounded-lg border border-slate-200 bg-white p-3 ' + (r.kind === 'header' ? 'flex flex-wrap items-center gap-3' : 'flex flex-col gap-3')}
            style={{ gridColumn: (r.x + 1) + ' / span ' + r.w, gridRow: (r.y + 1) + ' / span ' + r.h }}>
            {r.parts.map((part) => (
              <div key={part.id} className={r.kind !== 'header' ? '' : WIDE.includes(part.type) ? 'min-w-0 flex-1' : 'flex-none'}>
                <Part part={part} pageId={page ? page.id : ''} go={setPageId} />
              </div>
            ))}
          </section>
        ))}
      </div>
    </div>
  );
}
`;
