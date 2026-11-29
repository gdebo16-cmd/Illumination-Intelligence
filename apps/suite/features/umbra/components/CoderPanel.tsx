'use client';

// Coder settings above a Coder Flicker's chat: Test-first mode, and the Checklist queue that works
// through a checklist one item per run (features/umbra/server/coder-queue.ts, /api/umbra/bots/<id>/coder).

import { useCallback, useEffect, useState } from 'react';

interface Queue { checklist: string; workspace: string | null; status: 'running' | 'blocked' | 'stopped' | 'done'; doneItems: number; maxItems: number; note: string | null }

const STATUS: Record<Queue['status'], string> = { running: 'Working', blocked: 'Paused', stopped: 'Stopped', done: 'Done' };

export default function CoderPanel({ botId }: { botId: string }) {
  const [testFirst, setTestFirst] = useState(false);
  const [queue, setQueue] = useState<Queue | null>(null);
  const [checklist, setChecklist] = useState('');
  const [workspace, setWorkspace] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  const apply = useCallback((data: { testFirst?: boolean; queue?: Queue | null; error?: string }) => {
    if (data.error) setError(data.error);
    if (typeof data.testFirst === 'boolean') setTestFirst(data.testFirst);
    if (data.queue !== undefined) {
      setQueue(data.queue);
      if (data.queue) {
        setChecklist((cur) => cur || data.queue!.checklist);
        setWorkspace((cur) => cur || data.queue!.workspace || '');
      }
    }
  }, []);

  const load = useCallback(async () => {
    const res = await fetch(`/api/umbra/bots/${botId}/coder`, { cache: 'no-store' }).catch(() => null);
    if (res?.ok) apply(await res.json());
  }, [botId, apply]);

  useEffect(() => {
    void load();
  }, [load]);

  const running = queue?.status === 'running';
  useEffect(() => {
    if (!running) return;
    const timer = setInterval(() => void load(), 20_000);
    return () => clearInterval(timer);
  }, [running, load]);

  const post = async (body: Record<string, unknown>) => {
    setBusy(true);
    setError('');
    try {
      const res = await fetch(`/api/umbra/bots/${botId}/coder`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      apply(await res.json());
    } catch {
      setError('Couldn\u2019t reach the server.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <details className="umbra-coder-panel">
      <summary className="umbra-coder-summary">
        Coder settings
        {queue ? <span className={`umbra-coder-badge is-${queue.status}`}>{STATUS[queue.status]} · {queue.doneItems}/{queue.maxItems}</span> : null}
      </summary>
      <label className="umbra-coder-row">
        <input type="checkbox" role="switch" checked={testFirst} disabled={busy} onChange={(e) => void post({ testFirst: e.target.checked })} />
        <span>Test-first mode: write a failing test for each item, then make it pass</span>
      </label>
      <div className="umbra-coder-queue">
        <span className="umbra-coder-label">Checklist queue (one item per run, next one starts after each commit)</span>
        <input className="umbra-coder-input" value={checklist} onChange={(e) => setChecklist(e.target.value)} placeholder="e.g. the Real terrain track T0–T10 in docs/CHECKLIST.md" aria-label="Checklist to work through" />
        <div className="umbra-coder-row">
          <input className="umbra-coder-input" value={workspace} onChange={(e) => setWorkspace(e.target.value)} placeholder="Project folder, e.g. C:\Users\gdebo\Projects\tenebris-coder-test" aria-label="Project folder" />
          {running ? (
            <button type="button" className="umbra-coder-arrow" disabled={busy} onClick={() => void post({ action: 'stop' })} aria-label="Stop the checklist queue" title="Stop after the current run">←</button>
          ) : (
            <button type="button" className="umbra-coder-arrow" disabled={busy || !checklist.trim()} onClick={() => void post({ action: 'start', checklist, workspace })} aria-label="Start the checklist queue" title="Start">→</button>
          )}
        </div>
        {queue?.note ? <p className="umbra-coder-note">{queue.note}</p> : null}
        {error ? <p className="umbra-coder-note is-error" role="alert">{error}</p> : null}
      </div>
    </details>
  );
}