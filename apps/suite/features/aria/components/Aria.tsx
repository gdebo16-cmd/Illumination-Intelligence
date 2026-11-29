'use client';

// /aria — Aria, the sound creator: describe a sound, pick what kind and how long, and it is made on
// this PC with Stable Audio 3 (through ComfyUI, in the same line for the graphics card as Prism).
// Sound effects, ambience and instrumental music. A Song is made with a second model (ACE-Step),
// from a style and lyrics, and that one sings. Nothing here speaks. "For a video" has a third model
// (MMAudio) watch one of your videos and make sound that fits it.
//
// The page shows ONE sound: the newest, or the one picked in the side panel (the ☰ button), which
// lists the latest few and leads to the Library, where all of them are, and to the soundboard.
//
// Making a sound is a background job (features/aria/server/sounds.ts): the page asks for it, then
// checks every couple of seconds until it is done, so leaving the page loses nothing.

import Link from 'next/link';
import { useCallback, useEffect, useState } from 'react';
import AppShell from '@/core/shell/AppShell';
import QueueNotice from '@/core/shell/QueueNotice';
import useSidebar from '@/core/shell/hooks/use-sidebar';
import { useCreatorView, type AssetView } from '@/core/creators/views';
import VoicePicker, { wavAsText, type VoiceChoice } from './VoicePicker';
import {
  LYRICS_LIMIT, MIN_SECONDS, MUSIC_MAKERS, PROMPT_LIMIT, RECENT_SOUNDS, SONG_MOODS, SONG_SPEEDS, SOUND_KINDS, SOUND_QUALITIES, THEME_LIMIT,
  findSinger, findSoundKind, maxSecondsFor, type MusicMakerId, type SongMoodId, type SongSpeedId, type SoundKindId, type SoundQualityId,
} from '@/features/aria/config';

interface Sound {
  id: string;
  prompt: string;
  kind: SoundKindId;
  seconds: number;
  expandedPrompt: string | null;
  lyrics: string | null;
  status: 'working' | 'done' | 'failed';
  error: string | null;
  took: number | null;
  createdAt: string;
  url: string | null;
  videoUrl: string | null;
  withVoice?: boolean;
  singer?: string | null;
  songModel?: boolean;
  quality?: string | null;
  /** A name it was given afterwards. Without one it goes by its description. */
  title?: string | null;
  /** A trimmed copy: the sound it was cut from. */
  trimOf?: string | null;
}

/** One of your videos, to pick. Drawn by the app that made it (core/creators/views.tsx). */
function VideoChoice({ asset, chosen, onPick }: { asset: AssetView; chosen: boolean; onPick: () => void }) {
  const view = useCreatorView(asset.plugin);
  return (
    <button type="button" className="aria-video-choice" aria-pressed={chosen} title={asset.title} onClick={onPick}>
      <span className="aria-video-choice-picture">{view ? <view.Preview asset={asset} /> : null}</span>
      <span className="aria-video-choice-title">{asset.title || 'A video'}</span>
    </button>
  );
}

const when = (iso: string) => new Date(iso).toLocaleString('en-US', { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });

export default function Aria() {
  const panel = useSidebar();
  const [sounds, setSounds] = useState<Sound[] | null>(null);
  const [prompt, setPrompt] = useState('');
  const [kind, setKind] = useState<SoundKindId>('effect');
  // The length follows the kind until you move the slider yourself.
  const [chosenSeconds, setChosenSeconds] = useState<number | null>(null);
  const isSong = kind === 'song';
  const forVideo = kind === 'video';
  // Music can be made with the sound model or with the song model (which then doesn't sing).
  const [maker, setMaker] = useState<MusicMakerId>('sound');
  const songModel = isSong || (kind === 'music' && maker === 'song');
  // Your videos, to pick one from (loaded the first time "For a video" is chosen), and the one picked.
  const [videos, setVideos] = useState<AssetView[] | null>(null);
  const [video, setVideo] = useState<string | null>(null);
  useEffect(() => {
    if (!forVideo || videos) return;
    let stop = false;
    // Opened from a video's "Add sound" button (/aria?video=<id>): that video goes first in the row,
    // and is fetched by itself when it is too old to be among the newest 60.
    const asked = new URLSearchParams(window.location.search).get('video');
    fetch('/api/assets?type=video&limit=60', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : []))
      .then(async (list: AssetView[]) => {
        let first = asked ? list.find((a) => a.id === asked) : undefined;
        if (asked && !first) {
          const one = await fetch(`/api/assets?id=${encodeURIComponent(asked)}`, { cache: 'no-store' }).then((res) => (res.ok ? res.json() : null)).catch(() => null);
          if (one?.asset?.type === 'video') first = one.asset as AssetView;
        }
        if (!stop) setVideos([...(first ? [first] : []), ...list.filter((a) => a.id !== first?.id)].filter((a) => a.status === 'done'));
      })
      .catch(() => { if (!stop) setVideos([]); });
    return () => { stop = true; };
  }, [forVideo, videos]);
  const seconds = Math.min(chosenSeconds ?? findSoundKind(kind).seconds, maxSecondsFor(kind));
  // A song's words, speed and mood.
  const [lyrics, setLyrics] = useState('');
  const [speed, setSpeed] = useState<SongSpeedId>('medium');
  const [mood, setMood] = useState<SongMoodId>('bright');
  // The lyric writer: what the song is about, and whether it is writing right now.
  const [theme, setTheme] = useState('');
  const [writing, setWriting] = useState(false);
  // Whose voice sings it: the model's own, a ready-made singer, your saved voice, or a recording made just now.
  const [voice, setVoice] = useState<VoiceChoice>({ voice: 'none' });
  // (A new recording is chosen but nothing is recorded yet: there is nothing to sing with.)
  const voiceMissing = isSong && voice.voice === 'fresh' && !voice.wav;
  // Have a small language model turn a short idea into a detailed description first.
  const [expand, setExpand] = useState(true);
  // Fast (the quick model) or Best (the full one), for everything the sound model makes.
  const [quality, setQuality] = useState<SoundQualityId>('fast');
  const [sending, setSending] = useState(false);
  const [error, setError] = useState('');
  // Which sound the page shows: one picked in the side panel or asked for in the address
  // (/aria?asset=<id>, from the Library). Null means the newest.
  const [picked, setPicked] = useState<string | null>(null);
  const [onBoard, setOnBoard] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      // The sound asked for in the address rides along, so the list holds it however old it is.
      const id = new URLSearchParams(window.location.search).get('asset');
      const res = await fetch(`/api/aria/sounds${id ? `?asset=${encodeURIComponent(id)}` : ''}`, { cache: 'no-store' });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setError(data.error ?? 'Could not load your sounds.');
        setSounds((list) => list ?? []);
        return;
      }
      setSounds((await res.json()) as Sound[]);
    } catch {
      // try again on the next check
    }
  }, []);

  useEffect(() => {
    // Read the address once the page is in the browser, then load the list.
    const address = new URLSearchParams(window.location.search);
    const id = address.get('asset');
    const forThisVideo = address.get('video');
    void Promise.resolve().then(() => {
      setPicked(id);
      // Opened from a video's "Add sound" button: "For a video" is chosen, with that video picked.
      if (forThisVideo) {
        setKind('video');
        setVideo(forThisVideo);
      }
      void load();
    });
  }, [load]);

  // Coming back to the page (from another app, or after a Flicker made a sound) loads the list again.
  useEffect(() => {
    const again = () => {
      if (document.visibilityState === 'visible') void load();
    };
    document.addEventListener('visibilitychange', again);
    window.addEventListener('focus', again);
    return () => {
      document.removeEventListener('visibilitychange', again);
      window.removeEventListener('focus', again);
    };
  }, [load]);

  // While anything is still being made, check again every two seconds.
  const anyWorking = sounds?.some((s) => s.status === 'working') ?? false;
  useEffect(() => {
    if (!anyWorking) return;
    const timer = setInterval(() => void load(), 2000);
    return () => clearInterval(timer);
  }, [anyWorking, load]);

  // The list comes newest first; a sound asked for by address may have been added at the end.
  const newestFirst = sounds ? [...sounds].sort((a, b) => b.createdAt.localeCompare(a.createdAt)) : null;
  const recent = newestFirst?.slice(0, RECENT_SOUNDS) ?? [];
  const shown = (picked && sounds?.find((s) => s.id === picked)) || newestFirst?.[0] || null;

  const make = async (e: React.FormEvent) => {
    e.preventDefault();
    if (sending || voiceMissing || (forVideo ? !video : !prompt.trim())) return;
    setSending(true);
    setError('');
    try {
      const sungBy =
        voice.voice === 'saved' ? { voice: 'saved' }
        : voice.voice === 'singer' ? { voice: 'singer', singer: voice.singer }
        : voice.voice === 'fresh' && voice.wav ? { voice: 'fresh', voiceData: await wavAsText(voice.wav) }
        : {};
      const body = forVideo ? { prompt, kind, video }
        : isSong ? { prompt, kind, seconds, lyrics, speed, mood, ...sungBy }
        : songModel ? { prompt, kind, seconds, maker, speed, mood }
        : { prompt, kind, seconds, expand, quality };
      const res = await fetch('/api/aria/sounds', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error ?? 'Could not start the sound.');
      // (A check that was already on its way may have brought the new sound too: keep one copy.)
      setSounds((list) => [data as Sound, ...(list ?? []).filter((s) => s.id !== (data as Sound).id)]);
      setPicked(null); // the page shows the new one
      void load();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  };

  const writeLyrics = async () => {
    if (writing || !theme.trim()) return;
    if (lyrics.trim() && !window.confirm('Replace the words that are there now?')) return;
    setWriting(true);
    setError('');
    try {
      const res = await fetch('/api/aria/lyrics', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ theme, style: prompt, seconds }) });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error ?? 'Could not write the lyrics.');
      setLyrics(data.lyrics as string);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setWriting(false);
    }
  };

  const remove = async (sound: Sound) => {
    if (!window.confirm('Delete this sound? This can’t be undone. It also comes off your soundboard.')) return;
    setError('');
    const res = await fetch(`/api/aria/sounds/${sound.id}`, { method: 'DELETE' });
    // Already gone (deleted somewhere else) counts as deleted.
    if (res.ok || res.status === 404) {
      setSounds((list) => (list ?? []).filter((s) => s.id !== sound.id));
      setPicked(null);
    } else setError((await res.json().catch(() => ({}))).error ?? 'Could not delete that sound.');
  };

  const addToBoard = async (sound: Sound) => {
    setError('');
    const res = await fetch('/api/aria/board', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ soundId: sound.id }) }).catch(() => null);
    if (res?.ok) setOnBoard(sound.id);
    else setError((await res?.json().catch(() => ({})))?.error ?? 'Could not put that sound on your soundboard.');
  };

  const sidePanel = (
    <div className="aria-sidebar-content">
      <Link href="/aria/soundboard" className="aria-side-link">Soundboard</Link>
      <span className="sidebar-separator">Latest sounds</span>
      <div className="chat-list">
        {recent.length === 0 && <p className="aria-side-empty">{sounds === null ? 'Loading…' : 'No sounds yet.'}</p>}
        {recent.map((s) => (
          <div key={s.id} className={`chat-row ${shown?.id === s.id ? 'is-current' : ''}`}>
            <button
              type="button"
              className="chat-button"
              aria-current={shown?.id === s.id}
              title={s.title || s.prompt}
              onClick={() => {
                setPicked(s.id);
                panel.closeOnPhone();
              }}
            >
              {s.title || s.prompt}
              <span className="aria-side-meta">{findSoundKind(s.kind).name} · {s.status === 'working' ? 'being made…' : s.status === 'failed' ? 'failed' : `${s.seconds} s`}{s.trimOf ? ' · trimmed' : ''}</span>
            </button>
          </div>
        ))}
      </div>
      <Link href="/library" className="aria-side-link">View library</Link>
    </div>
  );

  return (
    <AppShell appId="aria" sidebar={{ panel, title: 'Aria', label: 'latest sounds', content: sidePanel, className: 'aria-sidebar' }}>
    <main className="umbra">
      <QueueNotice active={anyWorking || writing} />
      <div className="umbra-page aria">
        <h1 className="aria-title">Aria</h1>
        <p className="aria-intro">Describe a sound and Aria makes it on this PC: sound effects, ambience, instrumental music, songs with singing, and sound that fits one of your videos. It doesn’t speak.</p>

        <form className="aria-form" onSubmit={make}>
          <div className="artifact-tabs" role="group" aria-label="Kind of sound">
            {SOUND_KINDS.map((k) => (
              <button key={k.id} type="button" aria-pressed={kind === k.id} onClick={() => setKind(k.id)}>
                {k.name}
              </button>
            ))}
          </div>
          {forVideo && (
            <>
              <p className="aria-hint">Pick a video. Aria watches it and makes sound that fits what happens, as long as the video (up to 30 seconds).</p>
              {videos === null && <p className="aria-hint">Loading your videos…</p>}
              {videos?.length === 0 && <p className="aria-hint">You have no videos yet. Make one in Prism first.</p>}
              {videos && videos.length > 0 && (
                <div className="aria-video-choices" role="group" aria-label="Your videos">
                  {videos.map((v) => <VideoChoice key={v.id} asset={v} chosen={video === v.id} onPick={() => setVideo(v.id)} />)}
                </div>
              )}
            </>
          )}
          <textarea
            className="aria-prompt"
            aria-label={isSong ? 'Describe the style of the song' : 'Describe the sound'}
            placeholder={findSoundKind(kind).hint}
            value={prompt}
            maxLength={PROMPT_LIMIT}
            rows={3}
            onChange={(e) => setPrompt(e.target.value)}
          />
          {kind === 'music' && (
            <span className="aria-choice aria-choice-wide">
              <span className="aria-choice-name" aria-hidden="true">Made with</span>
              <div className="artifact-tabs" role="group" aria-label="What makes the music">
                {MUSIC_MAKERS.map((m) => (
                  <button key={m.id} type="button" aria-pressed={maker === m.id} title={m.note} onClick={() => setMaker(m.id)}>{m.name}</button>
                ))}
              </div>
              <span className="aria-hint">{MUSIC_MAKERS.find((m) => m.id === maker)?.note}</span>
            </span>
          )}
          {isSong && (
            <>
              <div className="aria-lyric-writer">
                <input
                  className="aria-prompt aria-theme"
                  aria-label="What the song is about"
                  placeholder="What is the song about? A fisherman who misses home…"
                  value={theme}
                  maxLength={THEME_LIMIT}
                  onChange={(e) => setTheme(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault(); // Enter writes the lyrics; it must not start the song
                      void writeLyrics();
                    }
                  }}
                />
                <button type="button" className="aria-voice-button" disabled={writing || !theme.trim()} onClick={() => void writeLyrics()}>
                  {writing ? 'Writing…' : 'Write the lyrics for me'}
                </button>
              </div>
              <p className="aria-hint">The words to sing, one line each: write your own, or have them written from a theme above and change what you like. Leave empty for no singing. Lines like [verse] and [chorus] mark the parts of the song.</p>
              <textarea
                className="aria-prompt aria-lyrics"
                aria-label="The words of the song"
                placeholder={'[verse]\nThe lantern burns low on the hill\n\n[chorus]\nCome home, come home'}
                value={lyrics}
                maxLength={LYRICS_LIMIT}
                rows={7}
                onChange={(e) => setLyrics(e.target.value)}
              />
            </>
          )}
          {songModel && (
            <div className="aria-row aria-song-choices">
              <span className="aria-choice">
                <span className="aria-choice-name" aria-hidden="true">Speed</span>
                <div className="artifact-tabs" role="group" aria-label="Speed">
                  {SONG_SPEEDS.map((s) => (
                    <button key={s.id} type="button" aria-pressed={speed === s.id} onClick={() => setSpeed(s.id)}>{s.name}</button>
                  ))}
                </div>
              </span>
              <span className="aria-choice">
                <span className="aria-choice-name" aria-hidden="true">Mood</span>
                <div className="artifact-tabs" role="group" aria-label="Mood">
                  {SONG_MOODS.map((m) => (
                    <button key={m.id} type="button" aria-pressed={mood === m.id} onClick={() => setMood(m.id)}>{m.name}</button>
                  ))}
                </div>
              </span>
            </div>
          )}
          {isSong && <VoicePicker onChange={setVoice} />}
          {!songModel && !forVideo && (
            <span className="aria-choice aria-choice-wide">
              <span className="aria-choice-name" aria-hidden="true">Quality</span>
              <div className="artifact-tabs" role="group" aria-label="Quality">
                {SOUND_QUALITIES.map((q) => (
                  <button key={q.id} type="button" aria-pressed={quality === q.id} title={q.note} onClick={() => setQuality(q.id)}>{q.name}</button>
                ))}
              </div>
              <span className="aria-hint">{SOUND_QUALITIES.find((q) => q.id === quality)?.note}</span>
            </span>
          )}
          <div className="aria-row">
            {!forVideo && (
            <label className="aria-length">
              Length: <strong>{seconds} s</strong>
              <input type="range" min={MIN_SECONDS} max={maxSecondsFor(kind)} value={seconds} onChange={(e) => setChosenSeconds(Number(e.target.value))} />
            </label>
            )}
            {!songModel && !forVideo && (
              <label className="aria-expand" title="A small language model rewrites a short idea into a detailed description before the sound is made.">
                <input type="checkbox" checked={expand} onChange={(e) => setExpand(e.target.checked)} />
                Expand my description
              </label>
            )}
            <button type="submit" className="aria-make" disabled={sending || voiceMissing || (forVideo ? !video : !prompt.trim())}>
              {sending ? 'Starting…' : isSong ? 'Make the song' : forVideo ? 'Make sound for this video' : 'Make the sound'}
            </button>
          </div>
        </form>

        {error && <p className="umbra-error" role="alert">{error}</p>}
        {sounds === null && <p className="umbra-muted">Loading…</p>}
        {sounds?.length === 0 && <p className="umbra-muted">No sounds yet. Describe one above.</p>}

        {shown && (
          <section className="aria-sound" aria-label={shown.id === newestFirst?.[0]?.id ? 'Your newest sound' : 'The sound you picked'}>
            <div className="aria-sound-text">
              <span className="aria-sound-prompt">{shown.title || shown.prompt}</span>
              <span className="aria-sound-meta">
                {findSoundKind(shown.kind).name} · {shown.seconds} s · {when(shown.createdAt)}
                {shown.trimOf && ' · trimmed'}
                {shown.songModel && ' · song model'}
                {shown.quality === 'best' && ' · best quality'}
                {shown.withVoice && ` · sung by ${findSinger(shown.singer)?.name ?? 'a recorded voice'}`}
                {shown.took != null && ` · made in ${Math.round(shown.took)} s`}
              </span>
              {shown.expandedPrompt && <span className="aria-sound-expanded">Expanded to: {shown.expandedPrompt}</span>}
              {shown.lyrics && (
                <details className="aria-sound-lyrics">
                  <summary>Lyrics</summary>
                  <p>{shown.lyrics}</p>
                </details>
              )}
            </div>
            {shown.status === 'working' && <p className="aria-sound-state">Being made… It waits its turn for the graphics card.</p>}
            {shown.status === 'failed' && <p className="aria-sound-state is-failed">{shown.error ?? 'This sound could not be made.'}</p>}
            {/* The key gives each sound its own player, so picking another one never carries the old one's place along. */}
            {shown.status === 'done' && shown.videoUrl && <video key={shown.id} className="aria-video" src={shown.videoUrl} controls playsInline preload="metadata" />}
            {shown.status === 'done' && shown.url && !shown.videoUrl && <audio key={shown.id} className="aria-player" src={shown.url} controls preload="none" />}
            <div className="aria-sound-actions">
              {shown.status === 'done' && shown.url && <a href={shown.url} download={`${(shown.title || shown.prompt).slice(0, 40).replace(/[^\w .-]+/g, '_') || 'sound'}.mp3`}>{shown.videoUrl ? 'Download the sound' : 'Download'}</a>}
              {shown.status === 'done' && shown.videoUrl && <a href={shown.videoUrl} download="video-with-sound.mp4">Download the video</a>}
              {shown.status === 'done' && shown.url && (
                onBoard === shown.id
                  ? <Link href="/aria/soundboard">On your soundboard →</Link>
                  : <button type="button" onClick={() => void addToBoard(shown)}>Add to soundboard</button>
              )}
              {shown.status !== 'working' && <button type="button" onClick={() => void remove(shown)}>Delete</button>}
            </div>
          </section>
        )}
        {sounds && sounds.length > 1 && (
          <p className="aria-more">
            This is {shown?.id === newestFirst?.[0]?.id ? 'your newest sound' : 'the sound you picked'}. The latest few are in the side panel (☰), and all of them are in the <Link href="/library">Library</Link>.
          </p>
        )}
      </div>
    </main>
    </AppShell>
  );
}
