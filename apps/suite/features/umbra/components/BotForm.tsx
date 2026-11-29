'use client';

// The bot creator. Used for a new bot (/umbra/new) and for editing one (/umbra/<id>/edit).

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useState } from 'react';
import { BOT_LIMITS, BOT_MODELS, CODER_MODELS, CODER_MODEL_CHOICES, CODER_TOOL_IDS, EVERYDAY_TOOLS, DEFAULT_FLAME_COLOR, DEFAULT_TOOL_IDS, SHAPES, flameColor, flameShape, haloLook, isFlame, makeFlame, makeHaloLook, type BotMode } from '@/features/umbra/config/umbra';
import { canThink } from '@/core/models/catalog';
import Flame from './Flame';
import type { Bot, BotNote } from './types';
import { useUmbraMode } from './UmbraShell';

// New bots start with every tool switched on, except the Code helper (it needs a folder first).
const EMPTY = {
  name: '',
  flame: makeFlame(SHAPES[0].id, DEFAULT_FLAME_COLOR),
  personality: '',
  purpose: '',
  model: BOT_MODELS[0].id as string,
  tools: [...DEFAULT_TOOL_IDS] as string[],
  codeFolder: '',
  codeAutoWrite: false,
  think: false,
  mode: 'helper' as BotMode,
};
type TextField = 'name' | 'flame' | 'personality' | 'purpose' | 'model' | 'codeFolder';

export default function BotForm({ botId }: { botId?: string }) {
  const router = useRouter();
  const editing = Boolean(botId);
  const [form, setForm] = useState(EMPTY);
  const [notes, setNotes] = useState<BotNote[]>([]);
  const [shared, setShared] = useState<BotNote[]>([]);
  const [loaded, setLoaded] = useState(!editing);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  // A look made in Halo, kept so you can switch to a drawn shape and back without losing it.
  const [fromHalo, setFromHalo] = useState('');
  const isHalo = Boolean(haloLook(form.flame));
  // The Coder side: a Halo look, one of the two coding models, and only the Raider computer tools and Memory.
  const isCoder = form.mode === 'coder';
  const [looks, setLooks] = useState<string[]>([]);
  const models: readonly { id: string; name: string }[] = isCoder ? CODER_MODEL_CHOICES : BOT_MODELS;
  const [, setSide] = useUmbraMode();
  useEffect(() => {
    if (loaded) setSide(form.mode);
  }, [loaded, form.mode, setSide]);
  // The looks made with the Flicker template (/umbra/looks/new). Both sides can use them.
  useEffect(() => {
    fetch('/api/umbra/looks')
      .then((res) => (res.ok ? res.json() : { looks: [] }))
      .then((found: { looks?: string[] }) => setLooks(found.looks ?? []))
      .catch(() => {});
  }, []);

  // "Add to Umbra" in Halo opens /umbra/new?look=halo:<id>#color: start with that look.
  useEffect(() => {
    if (botId) return;
    const params = new URLSearchParams(window.location.search);
    const look = params.get('look');
    if (params.get('mode') === 'coder') setForm((cur) => ({ ...cur, mode: 'coder', model: CODER_MODELS[0].id, tools: [...CODER_TOOL_IDS] }));
    if (look && haloLook(look) && isFlame(look)) {
      setFromHalo(look);
      setForm((cur) => ({ ...cur, flame: look }));
    }
  }, [botId]);

  // When editing, fill the form with the bot's current settings, and load what it remembers.
  useEffect(() => {
    if (!botId) return;
    fetch(`/api/umbra/bots/${botId}`)
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error ?? 'Could not load this Flicker.');
        const bot: Bot = await res.json();
        setForm({
          name: bot.name, flame: bot.flame, personality: bot.personality, purpose: bot.purpose, model: bot.model, tools: bot.tools,
          codeFolder: bot.codeFolder ?? '', codeAutoWrite: Boolean(bot.codeAutoWrite), think: Boolean(bot.think), mode: bot.mode ?? 'helper',
        });
        if (haloLook(bot.flame)) setFromHalo(bot.flame);
        setLoaded(true);
      })
      .catch((err: Error) => setError(err.message));
    fetch(`/api/umbra/bots/${botId}/notes`)
      .then((res) => (res.ok ? res.json() : { flicker: [], shared: [] }))
      .then((found: { flicker?: BotNote[]; shared?: BotNote[] }) => {
        setNotes(found.flicker ?? []);
        setShared(found.shared ?? []);
      })
      .catch(() => {});
  }, [botId]);

  const set = (field: TextField) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));

  const toggleTool = (id: string) =>
    setForm((f) => ({ ...f, tools: f.tools.includes(id) ? f.tools.filter((t) => t !== id) : [...f.tools, id] }));

  const forget = async (note: BotNote) => {
    const res = await fetch(`/api/umbra/bots/${botId}/notes?note=${encodeURIComponent(note.id)}`, { method: 'DELETE' });
    if (!res.ok) return;
    setNotes((list) => list.filter((n) => n.id !== note.id));
    setShared((list) => list.filter((n) => n.id !== note.id));
  };

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const res = await fetch(editing ? `/api/umbra/bots/${botId}` : '/api/umbra/bots', {
        method: editing ? 'PUT' : 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not save the Flicker.');
      router.push(`/umbra/${data.id}`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const remove = async () => {
    if (!window.confirm(`Delete ${form.name || 'this Flicker'} and its whole chat? This can't be undone.`)) return;
    const res = await fetch(`/api/umbra/bots/${botId}`, { method: 'DELETE' });
    if (res.ok) router.push('/umbra');
    else setError('Could not delete the Flicker.');
  };

  return (
    <main className="umbra">
      <form className="umbra-page umbra-form" onSubmit={save} style={{ '--bot-color': flameColor(form.flame) } as React.CSSProperties}>
        <Link href={editing ? `/umbra/${botId}` : '/umbra'} className="umbra-back">← {editing ? 'Back to chat' : 'Your Flickers'}</Link>
        <h1>{editing ? `Edit ${form.name || 'Flicker'}` : isCoder ? 'Create a coder Flicker' : 'Create a Flicker'}</h1>

        {!loaded && !error && <p className="umbra-muted">Loading…</p>}

        {loaded && (
          <>
            {isCoder ? (
            <fieldset className="umbra-field">
              <legend className="umbra-label">Pick its look</legend>
              <div className="umbra-flames" role="radiogroup">
                {[...(fromHalo ? [fromHalo] : []), ...looks.filter((id) => id !== haloLook(fromHalo)).map((id) => makeHaloLook(id, DEFAULT_FLAME_COLOR))].map((look) => (
                  <button
                    key={look}
                    type="button"
                    role="radio"
                    aria-checked={form.flame === look}
                    aria-label="Look"
                    className="umbra-flame-option"
                    onClick={() => setForm((cur) => ({ ...cur, flame: look }))}
                  >
                    <Flame flame={look} size={64} />
                  </button>
                ))}
              </div>
              <Link href="/umbra/looks/new" className="umbra-muted umbra-hint">Make a new look with the Flicker template &rarr;</Link>
            </fieldset>
            ) : (
            <fieldset className="umbra-field">
              <legend className="umbra-label">Pick a shape</legend>
              {/* Art's six pearl shapes (a clean palette), each with its idle loop. Picking one keeps the color you chose below. */}
              <div className="umbra-flames" role="radiogroup">
                {fromHalo && (
                  <button
                    type="button"
                    role="radio"
                    aria-checked={form.flame === fromHalo}
                    aria-label="Made in Halo"
                    title="Made in Halo"
                    className="umbra-flame-option"
                    onClick={() => setForm((cur) => ({ ...cur, flame: fromHalo }))}
                  >
                    <Flame flame={fromHalo} size={64} />
                  </button>
                )}
                {/* Looks you made earlier with the Flicker template. */}
                {looks.filter((id) => id !== haloLook(fromHalo)).map((id) => makeHaloLook(id, DEFAULT_FLAME_COLOR)).map((look) => (
                  <button
                    key={look}
                    type="button"
                    role="radio"
                    aria-checked={form.flame === look}
                    aria-label="Made with the Flicker template"
                    title="Made with the Flicker template"
                    className="umbra-flame-option"
                    onClick={() => setForm((cur) => ({ ...cur, flame: look }))}
                  >
                    <Flame flame={look} size={64} />
                  </button>
                ))}
                {SHAPES.map((s) => (
                  <button
                    key={s.id}
                    type="button"
                    role="radio"
                    aria-checked={!isHalo && flameShape(form.flame) === s.id}
                    aria-label={s.name}
                    title={s.name}
                    className="umbra-flame-option"
                    onClick={() => setForm((cur) => ({ ...cur, flame: makeFlame(s.id, flameColor(cur.flame)) }))}
                  >
                    <Flame flame={s.id} size={64} />
                  </button>
                ))}
              </div>
              {/* Then any color at all: the white shape is tinted to match. A Halo look has its own colours. */}
              {isHalo ? (
                <div className="umbra-flame-custom">
                  <Flame flame={form.flame} size={56} />
                  <span>
                    <span className="umbra-tool-name">Made in Halo</span>
                    <span className="umbra-tool-description">This Flicker uses an animation made with the Flicker template. To change how it looks, make a new one and pick it here.</span>
                  </span>
                </div>
              ) : (
              <label className="umbra-flame-custom">
                <Flame flame={form.flame} size={56} />
                <span>
                  <span className="umbra-tool-name">Pick its color</span>
                  <span className="umbra-tool-description">Tap the swatch to choose any color. This is how your Flicker will look.</span>
                </span>
                <input
                  type="color"
                  aria-label="Flicker color"
                  value={flameColor(form.flame)}
                  onChange={(e) => setForm((cur) => ({ ...cur, flame: makeFlame(flameShape(cur.flame), e.target.value) }))}
                />
              </label>
              )}
              <Link href="/umbra/looks/new" className="umbra-muted umbra-hint">Or make your own look with the Flicker template &rarr;</Link>
            </fieldset>
            )}

            <label className="umbra-field">
              <span className="umbra-label">Name</span>
              <input value={form.name} onChange={set('name')} maxLength={BOT_LIMITS.name} placeholder="e.g. Ember" required />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">What is it for?</span>
              <textarea
                value={form.purpose}
                onChange={set('purpose')}
                maxLength={BOT_LIMITS.purpose}
                rows={3}
                placeholder="e.g. Helps me plan healthy weeknight dinners and a shopping list."
              />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Personality</span>
              <textarea
                value={form.personality}
                onChange={set('personality')}
                maxLength={BOT_LIMITS.personality}
                rows={4}
                placeholder="e.g. Warm and upbeat, a little sarcastic, keeps answers short, loves a good pun."
              />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Brain (model)</span>
              <select value={form.model} onChange={set('model')}>
                {models.map((m) => (
                  <option key={m.id} value={m.id}>{m.name}</option>
                ))}
              </select>
            </label>

            {!isCoder && (<>
            {/* Only some brains can think; for the others the switch is greyed out. */}
            <label className={`umbra-tool ${canThink(form.model) ? '' : 'is-unavailable'}`}>
              <input
                type="checkbox"
                role="switch"
                checked={form.think && canThink(form.model)}
                disabled={!canThink(form.model)}
                onChange={(e) => setForm((f) => ({ ...f, think: e.target.checked }))}
              />
              <span>
                <span className="umbra-tool-name">Think before answering</span>
                <span className="umbra-tool-description">
                  {canThink(form.model)
                    ? 'Off: answers straight away. On: works through the problem first and shows its thinking in the chat. Better at hard jobs, slower on every reply.'
                    : 'This brain can’t think step by step. Pick another brain to use this.'}
                </span>
              </span>
            </label>

            <fieldset className="umbra-field">
              <legend className="umbra-label">Tools it can use</legend>
              <div className="umbra-tools">
                {/* Only the everyday tools: coding lives in the Code tutor now (features/umbra/config/umbra.ts PARKED_TOOL_IDS). */}
                {EVERYDAY_TOOLS.map((tool) => (
                  <label key={tool.id} className="umbra-tool">
                    <input type="checkbox" role="switch" checked={form.tools.includes(tool.id)} onChange={() => toggleTool(tool.id)} />
                    <span>
                      <span className="umbra-tool-name">{tool.name}</span>
                      <span className="umbra-tool-description">{tool.description}</span>
                    </span>
                  </label>
                ))}
              </div>
            </fieldset>
            </>)}

            {isCoder && (
              <p className="umbra-muted umbra-hint">Coder Flickers work on the real Raider PC (commands, files and git) and remember what you tell them. Anything risky asks for your OK first.</p>
            )}

            {form.tools.includes('code') && (
              <fieldset className="umbra-field umbra-code-settings">
                <legend className="umbra-label">Code helper</legend>
                <label className="umbra-field">
                  <span className="umbra-muted umbra-hint">The project folder it may look at. It can’t see anything outside this folder.</span>
                  <input
                    value={form.codeFolder}
                    onChange={set('codeFolder')}
                    placeholder={'e.g. C:\\Users\\you\\projects\\my-app'}
                    spellCheck={false}
                    autoCapitalize="off"
                    autoCorrect="off"
                    required
                  />
                </label>
                <label className="umbra-tool">
                  <input
                    type="checkbox"
                    role="switch"
                    checked={form.codeAutoWrite}
                    onChange={(e) => setForm((f) => ({ ...f, codeAutoWrite: e.target.checked }))}
                  />
                  <span>
                    <span className="umbra-tool-name">Change files without asking</span>
                    <span className="umbra-tool-description">
                      Off: every change waits for you to tap Apply. On: changes are written straight away.
                    </span>
                  </span>
                </label>
                <span className="umbra-muted umbra-hint">Tip: pick the “Qwen 3 Coder” brain above for code.</span>
              </fieldset>
            )}

            {editing && (
              <section className="umbra-field">
                <span className="umbra-label">What {form.name || 'it'} remembers about you</span>
                {notes.length === 0 ? (
                  <p className="umbra-muted umbra-notes-empty">
                    {form.tools.includes('notes')
                      ? 'Nothing of its own yet. It picks things up as you chat, and saves anything you ask it to remember.'
                      : 'Nothing. Turn on Memory above and it remembers things about you between chats.'}
                  </p>
                ) : (
                  <ul className="umbra-notes">
                    {notes.map((note) => (
                      <li key={note.id}>
                        <span>{note.content}</span>
                        <button type="button" onClick={() => forget(note)} aria-label={`Forget: ${note.content}`}>Forget</button>
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/umbra/memory" className="umbra-muted umbra-hint">See, edit or add to everything Lumen and your Flickers remember →</Link>
                {shared.length > 0 && form.tools.includes('notes') && (
                  <details className="umbra-notes-shared">
                    <summary className="umbra-muted">
                      Shared with Lumen and your other Flickers ({shared.length}). Forgetting one here forgets it everywhere.
                    </summary>
                    <ul className="umbra-notes">
                      {shared.map((note) => (
                        <li key={note.id}>
                          <span>{note.content}</span>
                          <button type="button" onClick={() => forget(note)} aria-label={`Forget everywhere: ${note.content}`}>Forget</button>
                        </li>
                      ))}
                    </ul>
                  </details>
                )}
              </section>
            )}

            {error && <p className="umbra-error" role="alert">{error}</p>}

            <div className="umbra-form-actions">
              <button type="submit" className="umbra-primary" disabled={saving || !form.name.trim() || (isCoder && !isHalo)}>
                {saving ? 'Saving…' : editing ? 'Save changes' : 'Bring it to life'}
              </button>
              {editing && (
                <button type="button" className="umbra-danger" onClick={remove}>Delete Flicker</button>
              )}
            </div>
          </>
        )}
        {!loaded && error && <p className="umbra-error" role="alert">{error}</p>}
      </form>
    </main>
  );
}
