'use client';
import { useCallback, useEffect, useState } from 'react';
import Link from 'next/link';
import AppShell from '@/core/shell/AppShell';
import { LORA_BASES } from '@/features/prism/config/lora-bases';
import type { LoraProject } from '@/features/prism/server/lora/projects';
import type { GpuStatus } from '@/features/prism/server/lora/jobs';
import type { ProjectState } from '@/features/prism/server/lora/state';
import { api, sendJson } from './api';
import Arrow from './Arrow';
import ProjectView from './ProjectView';

// Prism's LoRA Maker. Left: your projects and a form to start one. Right: the picked project, in
// four steps (pictures, captions, training, result). Everything is saved on the server, so you can
// close the page while a job runs and come back to it.
//
//   GET  /api/lora/projects            projects, base models, whether the card is free
//   POST /api/lora/projects            start a project
//   GET  /api/lora/projects/<id>       everything about one project (polled while a job runs)
// (the rest are in ProjectView.tsx)



export default function LoraMaker() {
  const [projects, setProjects] = useState<LoraProject[]>([]);
  const [gpu, setGpu] = useState<GpuStatus | null>(null);
  const [picked, setPicked] = useState<string | null>(null);
  const [state, setState] = useState<ProjectState | null>(null);
  const [error, setError] = useState('');

  const [name, setName] = useState('');
  const [trigger, setTrigger] = useState('');
  const [base, setBase] = useState<string>(LORA_BASES[0].id);
  const [creating, setCreating] = useState(false);

  const loadList = useCallback(async () => {
    try {
      const data = await api<{ projects: LoraProject[]; gpu: GpuStatus }>('/projects');
      setProjects(data.projects);
      setGpu(data.gpu);
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  const loadProject = useCallback(async (id: string) => {
    try {
      setState(await api<ProjectState>(`/projects/${id}`));
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadList();
  }, [loadList]);

  useEffect(() => {
    if (!picked) return;
    void loadProject(picked);
  }, [picked, loadProject]);

  // While a job runs, look again every few seconds (that's also what wraps up a finished job).
  const running = state?.job.state?.status === 'running';
  useEffect(() => {
    if (!picked || !running) return;
    const timer = setInterval(() => void loadProject(picked), 4000);
    return () => clearInterval(timer);
  }, [picked, running, loadProject]);

  const create = async () => {
    setCreating(true);
    setError('');
    try {
      const project = await api<LoraProject>('/projects', sendJson('POST', { name, trigger, base }));
      setName('');
      setTrigger('');
      await loadList();
      setPicked(project.id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setCreating(false);
    }
  };

  return (
    <AppShell appId="prism">
      <main className="prism lora">
        <div className="lora-page">
          <header className="lora-head">
            <Link className="lora-back" href="/prism">← Prism</Link>
            <h1>LoRA Maker</h1>
            <p>
              Teach Quicksketch or Qwen a look from 15 to 40 example pictures. Training uses the whole graphics card for an hour
              or more and is meant to run overnight, so don’t game or make pictures while it runs.
            </p>
          </header>

          {error && <p className="prism-error" role="alert">{error}</p>}
          {gpu && !gpu.ok && (
            <ul className="lora-warning" role="status">
              {gpu.reasons.map((r) => <li key={r}>{r}</li>)}
            </ul>
          )}

          <div className="lora-layout">
            <aside className="lora-side">
              <form
                className="lora-new"
                onSubmit={(e) => {
                  e.preventDefault();
                  void create();
                }}
              >
                <span className="prism-label">New LoRA</span>
                <input className="prism-select" placeholder="Name, e.g. Ink Sketch" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} aria-label="Name" />
                <input className="prism-select" placeholder="Trigger word, e.g. inksketchstyle" value={trigger} maxLength={60} onChange={(e) => setTrigger(e.target.value)} aria-label="Trigger word" />
                <select className="prism-select" value={base} onChange={(e) => setBase(e.target.value)} aria-label="Base model">
                  {LORA_BASES.map((b) => (
                    <option key={b.id} value={b.id} disabled={!b.enabled}>
                      {b.enabled ? b.name : `${b.name} — experimental, may not fit 16 GB`}
                    </option>
                  ))}
                </select>
                <p className="prism-note">{LORA_BASES.find((b) => b.id === base)?.note}</p>
                <button type="submit" className="lora-go" disabled={creating || !name.trim() || !trigger.trim()} aria-label="Create project" title="Create project">
                  <Arrow />
                </button>
              </form>

              <span className="prism-label">Your LoRAs</span>
              {projects.length === 0 && <p className="prism-note">None yet.</p>}
              <ul className="lora-projects">
                {projects.map((p) => (
                  <li key={p.id}>
                    <button type="button" className="lora-project" aria-pressed={picked === p.id} onClick={() => setPicked(p.id)}>
                      <strong>{p.name}</strong>
                      <span>{LORA_BASES.find((b) => b.id === p.base)?.name.replace(/ \(.*/, '')} · “{p.trigger}”</span>
                    </button>
                  </li>
                ))}
              </ul>
            </aside>

            <section className="lora-main">
              {state ? (
                <ProjectView state={state} reload={() => loadProject(state.project.id)} />
              ) : (
                <p className="prism-note">Start a LoRA on the left, or pick one.</p>
              )}
            </section>
          </div>
        </div>
      </main>
    </AppShell>
  );
}