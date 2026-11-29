'use client';

// /umbra/tutor — the Code tutor: your projects, each with its own tutoring chat (/umbra/<id>).
// The tutor only reads: it looks at a project's files, its recent changes and its notes, and
// explains them. Nothing in a project is ever changed from here (features/umbra/server/tutor.ts).

import Link from 'next/link';
import { useEffect, useState } from 'react';
import { BOT_MODELS, TUTOR_FLAME } from '@/features/umbra/config/umbra';
import { canThink } from '@/core/models/catalog';
import Flame from './Flame';
import { useUmbraSidebar } from './UmbraShell';
import type { Bot } from './types';

// New projects start on Big Brain Fish, thinking first: explanations are better for it, and speed
// matters less when you're reading along.
const EMPTY = { name: '', codeFolder: '', notesFile: '', model: BOT_MODELS[0].id as string, think: true, personality: '' };
type Form = typeof EMPTY;
/** One entry of a project's learning log (features/umbra/server/tutor.ts). */
interface LearningEntry {
  id: string;
  topic: string;
  status: 'understood' | 'fuzzy';
  note: string;
}

export default function TutorProjects() {
  const [projects, setProjects] = useState<Bot[] | null>(null);
  const [error, setError] = useState('');
  // The form: closed (null), a new project ('new'), or the id of the project being changed.
  const [editing, setEditing] = useState<string | null>(null);
  const [form, setForm] = useState<Form>(EMPTY);
  const [saving, setSaving] = useState(false);
  // The learning log of the project being changed (empty for a new one).
  const [learning, setLearning] = useState<LearningEntry[]>([]);

  const load = () =>
    fetch('/api/umbra/tutors')
      .then(async (res) => {
        if (!res.ok) throw new Error((await res.json()).error ?? 'Could not load your projects.');
        const list: Bot[] = await res.json();
        setProjects(list);
        if (list.length === 0) setEditing((cur) => cur ?? 'new'); // nothing yet: open the form straight away
      })
      .catch((err: Error) => setError(err.message));
  useEffect(() => {
    void load();
  }, []);

  useUmbraSidebar({
    title: 'Code tutor',
    items: [
      { label: 'New project', onClick: () => open(null) },
      { label: 'Your Flickers', href: '/umbra' },
    ],
  });

  const open = (project: Bot | null) => {
    setError('');
    setLearning([]);
    if (project) {
      fetch(`/api/umbra/tutors/${project.id}/learning`)
        .then((res) => (res.ok ? res.json() : []))
        .then(setLearning)
        .catch(() => {});
    }
    setEditing(project?.id ?? 'new');
    setForm(project
      ? { name: project.name, codeFolder: project.codeFolder, notesFile: project.notesFile, model: project.model, think: project.think, personality: project.personality }
      : EMPTY);
  };

  const set = (field: keyof Form) => (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement>) =>
    setForm((f) => ({ ...f, [field]: e.target.value }));

  const save = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setError('');
    try {
      const isNew = editing === 'new';
      const res = await fetch(isNew ? '/api/umbra/tutors' : `/api/umbra/tutors/${editing}`, {
        method: isNew ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(form),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not save the project.');
      setEditing(null);
      await load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const forget = async (entry: LearningEntry) => {
    const res = await fetch(`/api/umbra/tutors/${editing}/learning`, {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ entryId: entry.id }),
    });
    if (res.ok) setLearning((list) => list.filter((e) => e.id !== entry.id));
    else setError('Could not forget that entry.');
  };

  const remove = async () => {
    if (!editing || editing === 'new') return;
    if (!window.confirm(`Remove ${form.name || 'this project'} and its tutoring chat? The project's files aren't touched.`)) return;
    const res = await fetch(`/api/umbra/tutors/${editing}`, { method: 'DELETE' });
    if (res.ok) {
      setEditing(null);
      await load();
    } else setError('Could not remove the project.');
  };

  return (
    <main className="umbra" style={{ '--bot-color': '#5fe0a8' } as React.CSSProperties}>
      <div className="umbra-page">
        <Link href="/umbra" className="umbra-back">← Your Flickers</Link>
        <div className="umbra-intro">
          <div>
            <h1>Code tutor</h1>
            <p>
              Pick a project and ask about its code: what a file does, or what a recent change did. The tutor reads the real
              files and points to the lines it means. It never changes anything.
            </p>
          </div>
        </div>

        {error && !editing && <p className="umbra-error" role="alert">{error}</p>}

        <div className="umbra-grid">
          {projects?.map((p) => (
            <div key={p.id} className="umbra-card umbra-tutor-card">
              <Link href={`/umbra/${p.id}`} className="umbra-tutor-open">
                <Flame flame={p.flame} size={90} />
                <span className="umbra-card-name">{p.name}</span>
                <span className="umbra-card-purpose umbra-tutor-folder">{p.codeFolder}</span>
              </Link>
              <button type="button" className="umbra-tutor-edit" onClick={() => open(p)} aria-label={`Change ${p.name}`}>
                Settings
              </button>
            </div>
          ))}
          <button type="button" className="umbra-card umbra-card-new" onClick={() => open(null)}>
            <span className="umbra-card-plus" aria-hidden>+</span>
            <span className="umbra-card-name">Add a project</span>
            <span className="umbra-card-purpose">A folder of code to learn from</span>
          </button>
        </div>
        {projects === null && !error && <p className="umbra-muted">Finding your projects…</p>}

        {editing && (
          <form className="umbra-form umbra-tutor-form" onSubmit={save}>
            <h2>
              <Flame flame={TUTOR_FLAME} size={36} still /> {editing === 'new' ? 'Add a project' : `Change ${form.name || 'project'}`}
            </h2>

            <label className="umbra-field">
              <span className="umbra-label">Name</span>
              <input value={form.name} onChange={set('name')} maxLength={40} placeholder="e.g. Illumination suite" required />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Project folder</span>
              <span className="umbra-muted umbra-hint">The folder on this PC. The tutor can’t see anything outside it.</span>
              <input
                value={form.codeFolder}
                onChange={set('codeFolder')}
                placeholder={'e.g. C:\\Users\\you\\.cursor\\Illumination-Intelligence'}
                spellCheck={false}
                autoCapitalize="off"
                autoCorrect="off"
                required
              />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Notes file (optional)</span>
              <span className="umbra-muted umbra-hint">
                The project’s own notes, inside the folder. Leave empty to use AGENTS.md, CLAUDE.md or README.md, whichever it has.
              </span>
              <input value={form.notesFile} onChange={set('notesFile')} placeholder="e.g. apps/suite/AGENTS.md" spellCheck={false} autoCapitalize="off" />
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Brain (model)</span>
              <select value={form.model} onChange={set('model')}>
                {BOT_MODELS.map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
              </select>
            </label>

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
                  {canThink(form.model) ? 'Works out the explanation first. Slower, but clearer.' : 'This brain can’t think step by step.'}
                </span>
              </span>
            </label>

            <label className="umbra-field">
              <span className="umbra-label">Extra teaching notes (optional)</span>
              <textarea
                value={form.personality}
                onChange={set('personality')}
                maxLength={2000}
                rows={3}
                placeholder="e.g. I'm working on Prism right now, so connect examples to it when you can."
              />
            </label>

            {/* The learning log: what you've shown you understand here, and what's still fuzzy. */}
            {editing !== 'new' && (
              <section className="umbra-field">
                <span className="umbra-label">Learning log</span>
                {learning.length === 0 ? (
                  <p className="umbra-muted umbra-notes-empty">
                    Nothing yet. As you learn, the tutor notes what you’ve understood and what’s still fuzzy, and picks up from there next time.
                  </p>
                ) : (
                  <ul className="umbra-notes">
                    {learning.map((entry) => (
                      <li key={entry.id}>
                        <span>
                          <span className={`umbra-learning-status is-${entry.status}`}>
                            {entry.status === 'understood' ? 'Understood' : 'Still fuzzy'}
                          </span>{' '}
                          <strong>{entry.topic}</strong>
                          {entry.note && <> · {entry.note}</>}
                        </span>
                        <button type="button" onClick={() => forget(entry)} aria-label={`Forget: ${entry.topic}`}>Forget</button>
                      </li>
                    ))}
                  </ul>
                )}
              </section>
            )}

            {error && <p className="umbra-error" role="alert">{error}</p>}

            <div className="umbra-form-actions">
              <button type="submit" className="umbra-primary" disabled={saving || !form.name.trim() || !form.codeFolder.trim()}>
                {saving ? 'Saving…' : editing === 'new' ? 'Add project' : 'Save changes'}
              </button>
              {projects && projects.length > 0 && (
                <button type="button" onClick={() => { setEditing(null); setError(''); }}>Cancel</button>
              )}
              {editing !== 'new' && <button type="button" className="umbra-danger" onClick={remove}>Remove project</button>}
            </div>
          </form>
        )}
      </div>
    </main>
  );
}
