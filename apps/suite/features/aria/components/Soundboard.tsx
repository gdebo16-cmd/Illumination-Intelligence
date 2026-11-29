'use client';

// /aria/soundboard — the soundboard: a screen full of buttons, each playing one of your Aria sounds.
//
// Press a button and its sound plays; press it again and it stops. Several can play at once (rain
// under a tavern under a sword fight). A button set to "round and round" keeps playing until it is
// pressed again: for ambience and music. The first ten buttons also answer to the keys 1 to 9 and 0.
//
// "Add sounds" lists your finished sounds to put on the board. "Change buttons" turns the board into
// its editing form: each button can be renamed, coloured, moved, made louder or quieter, set to go
// round and round, or taken off. The board is kept per profile (features/aria/server/soundboard.ts).

import Link from 'next/link';
import { useCallback, useEffect, useRef, useState } from 'react';
import AppShell from '@/core/shell/AppShell';
import { BOARD_COLORS, BOARD_LABEL_LIMIT, findSoundKind, type SoundKindId } from '@/features/aria/config';

interface BoardButton {
  id: string;
  soundId: string;
  label: string;
  color: string;
  loop: boolean;
  volume: number;
  url: string;
  seconds: number;
}
interface Sound {
  id: string;
  prompt: string;
  kind: SoundKindId;
  seconds: number;
  status: 'working' | 'done' | 'failed';
}

// The keys for the first ten buttons, in order.
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0'];

export default function Soundboard() {
  const [board, setBoard] = useState<BoardButton[] | null>(null);
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState('');
  // Which buttons are playing right now, and how loud everything is.
  const [playing, setPlaying] = useState<ReadonlySet<string>>(new Set());
  const [master, setMaster] = useState(1);
  // One player per button, made the first time the button is pressed.
  const players = useRef(new Map<string, HTMLAudioElement>());

  /** Ask the server something about the board; every answer is the whole board. */
  const ask = useCallback(async (address: string, method = 'GET', body?: unknown) => {
    setError('');
    try {
      const res = await fetch(address, { method, cache: 'no-store', ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
      const data = await res.json().catch(() => null);
      if (!res.ok || !Array.isArray(data)) throw new Error(data?.error ?? 'The soundboard couldn’t be reached.');
      setBoard(data as BoardButton[]);
    } catch (err) {
      setError((err as Error).message);
      setBoard((old) => old ?? []);
    }
  }, []);

  useEffect(() => {
    void Promise.resolve().then(() => ask('/api/aria/board'));
  }, [ask]);

  // Your sounds, for "Add sounds": loaded when that is first opened.
  useEffect(() => {
    if (!adding || sounds) return;
    let stop = false;
    fetch('/api/aria/sounds', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then((list: Sound[]) => { if (!stop) setSounds(list.filter((s) => s.status === 'done')); })
      .catch(() => { if (!stop) setSounds([]); });
    return () => { stop = true; };
  }, [adding, sounds]);

  const stop = useCallback((id: string) => {
    const player = players.current.get(id);
    if (player) {
      player.pause();
      player.currentTime = 0;
    }
    setPlaying((now) => {
      if (!now.has(id)) return now;
      const next = new Set(now);
      next.delete(id);
      return next;
    });
  }, []);

  const press = useCallback((button: BoardButton) => {
    let player = players.current.get(button.id);
    if (player && !player.paused) return stop(button.id);
    if (!player) {
      player = new Audio(button.url);
      player.preload = 'auto';
      player.onended = () => stop(button.id);
      players.current.set(button.id, player);
    }
    player.loop = button.loop;
    player.volume = Math.min(1, button.volume * master);
    player.currentTime = 0;
    setPlaying((now) => new Set(now).add(button.id));
    void player.play().catch(() => {
      stop(button.id);
      setError('That sound couldn’t be played. Is it still in Aria?');
    });
  }, [master, stop]);

  const stopAll = useCallback(() => {
    for (const player of players.current.values()) {
      player.pause();
      player.currentTime = 0;
    }
    setPlaying(new Set());
  }, []);

  // A change to a button's loudness or looping, or to the loudness of everything, reaches what is playing.
  useEffect(() => {
    for (const button of board ?? []) {
      const player = players.current.get(button.id);
      if (!player) continue;
      player.volume = Math.min(1, button.volume * master);
      player.loop = button.loop;
    }
  }, [board, master]);

  // Leaving the page stops everything.
  useEffect(() => {
    const all = players.current;
    return () => { for (const player of all.values()) player.pause(); };
  }, []);

  // The keys 1 to 9 and 0 press the first ten buttons; Escape stops everything. Not while typing.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      if (editing || e.ctrlKey || e.metaKey || e.altKey || (target && /^(INPUT|TEXTAREA|SELECT)$/.test(target.tagName))) return;
      if (e.key === 'Escape') return stopAll();
      const button = board?.[KEYS.indexOf(e.key)];
      if (button) press(button);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [board, editing, press, stopAll]);

  const change = (button: BoardButton, changes: Partial<Pick<BoardButton, 'label' | 'color' | 'loop' | 'volume'>>) => {
    // Shown at once, then saved: a slider must not wait for the server.
    setBoard((old) => old?.map((b) => (b.id === button.id ? { ...b, ...changes } : b)) ?? old);
    void ask(`/api/aria/board/${button.id}`, 'PATCH', changes);
  };
  const move = (index: number, by: number) => {
    if (!board) return;
    const to = index + by;
    if (to < 0 || to >= board.length) return;
    const next = [...board];
    [next[index], next[to]] = [next[to], next[index]];
    setBoard(next);
    void ask('/api/aria/board', 'PUT', { ids: next.map((b) => b.id) });
  };
  const remove = (button: BoardButton) => {
    stop(button.id);
    players.current.delete(button.id);
    void ask(`/api/aria/board/${button.id}`, 'DELETE');
  };

  const onBoard = new Set(board?.map((b) => b.soundId));

  return (
    <AppShell appId="aria">
    <main className="umbra">
      <div className="umbra-page aria aria-board-page">
        <Link href="/aria" className="umbra-back">← Aria</Link>
        <div className="aria-board-top">
          <h1 className="aria-board-title">Soundboard</h1>
          <label className="aria-board-master">
            Volume
            <input type="range" min={0} max={1} step={0.05} value={master} onChange={(e) => setMaster(Number(e.target.value))} aria-label="Volume of everything" />
          </label>
          <button type="button" className="aria-voice-button" disabled={playing.size === 0} onClick={stopAll}>Stop all</button>
          <button type="button" className="aria-voice-button" aria-pressed={adding} onClick={() => setAdding((on) => !on)}>{adding ? 'Done adding' : 'Add sounds'}</button>
          <button type="button" className="aria-voice-button" aria-pressed={editing} disabled={!board?.length} onClick={() => { stopAll(); setEditing((on) => !on); }}>{editing ? 'Done changing' : 'Change buttons'}</button>
        </div>

        {error && <p className="umbra-error" role="alert">{error}</p>}

        {adding && (
          <section className="aria-board-add" aria-label="Your sounds">
            {sounds === null && <p className="aria-hint">Loading your sounds…</p>}
            {sounds?.length === 0 && <p className="aria-hint">You have no finished sounds yet. <Link href="/aria">Make one in Aria</Link> first.</p>}
            {sounds && sounds.length > 0 && <p className="aria-hint">Your newest sounds. Press one to put it on the board; a sound can be on it more than once.</p>}
            <ul>
              {sounds?.map((s) => (
                <li key={s.id}>
                  <button type="button" onClick={() => void ask('/api/aria/board', 'POST', { soundId: s.id })}>
                    <span className="aria-board-add-name">{s.prompt}</span>
                    <span className="aria-board-add-meta">{findSoundKind(s.kind).name} · {s.seconds} s{onBoard.has(s.id) ? ' · on the board' : ''}</span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}

        {board === null && <p className="umbra-muted">Loading…</p>}
        {board?.length === 0 && !adding && (
          <p className="umbra-muted">Your soundboard is empty. Press “Add sounds” to put your Aria sounds on it, then press a button to play one.</p>
        )}

        <div className={`aria-board${editing ? ' is-editing' : ''}`}>
          {board?.map((button, index) => editing ? (
            <div key={button.id} className="aria-pad-edit" style={{ '--pad': button.color } as React.CSSProperties}>
              <input
                className="aria-pad-label"
                aria-label="What the button says"
                defaultValue={button.label}
                maxLength={BOARD_LABEL_LIMIT}
                onBlur={(e) => { if (e.target.value.trim() && e.target.value !== button.label) change(button, { label: e.target.value }); }}
              />
              <div className="aria-pad-colors" role="group" aria-label="Colour">
                {BOARD_COLORS.map((color) => (
                  <button key={color} type="button" aria-label={`Colour ${color}`} aria-pressed={button.color === color} style={{ background: color }} onClick={() => change(button, { color })} />
                ))}
              </div>
              <label className="aria-pad-row">
                <input type="checkbox" checked={button.loop} onChange={(e) => change(button, { loop: e.target.checked })} />
                Round and round
              </label>
              <label className="aria-pad-row">
                Loudness
                <input type="range" min={0} max={1} step={0.05} defaultValue={button.volume} onPointerUp={(e) => change(button, { volume: Number(e.currentTarget.value) })} onKeyUp={(e) => change(button, { volume: Number(e.currentTarget.value) })} />
              </label>
              <div className="aria-pad-row">
                <button type="button" disabled={index === 0} onClick={() => move(index, -1)} aria-label="Move earlier">←</button>
                <button type="button" disabled={index === board.length - 1} onClick={() => move(index, 1)} aria-label="Move later">→</button>
                <button type="button" onClick={() => remove(button)}>Take off</button>
              </div>
            </div>
          ) : (
            <button
              key={button.id}
              type="button"
              className="aria-pad"
              aria-pressed={playing.has(button.id)}
              style={{ '--pad': button.color } as React.CSSProperties}
              onClick={() => press(button)}
            >
              <span className="aria-pad-name">{button.label}</span>
              <span className="aria-pad-meta">
                {index < KEYS.length && <kbd>{KEYS[index]}</kbd>}
                {button.loop ? 'round and round' : `${button.seconds} s`}
              </span>
            </button>
          ))}
        </div>
      </div>
    </main>
    </AppShell>
  );
}
