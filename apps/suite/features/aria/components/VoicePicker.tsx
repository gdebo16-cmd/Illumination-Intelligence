'use client';

// The "Voice" part of a song in Aria: whose voice sings it.
//   - The model's own voice (as it has always been).
//   - A singer: one of the ready-made voices (SINGERS in config.ts), each with a sample to listen to.
//   - My saved voice: one recording kept for this profile, used again and again.
//   - A new recording: a script to read aloud is shown; press Record, read it, press Stop. It is used
//     for this song, and "Keep as my saved voice" makes it the saved one.
// Whichever voice it is, the song model is given a clip of it and sings the song with the sound of
// that voice (features/aria/server/sounds.ts explains how).
//
// The browser records in its own format (which differs between Chrome and Safari), so the recording
// is turned into a plain .wav here before it goes anywhere. The server and ComfyUI only see .wav.
//
// A browser lets a page use the microphone only on this PC's own address (localhost) or over https.

import { useCallback, useEffect, useRef, useState } from 'react';
import { SINGERS, VOICE_MAX_SECONDS, VOICE_MIN_SECONDS, VOICE_SCRIPTS, type SingerId } from '@/features/aria/config';

/** What the song form needs to know: whose voice, which singer, and the fresh recording when that is the choice. */
export type VoiceChoice = { voice: 'none' } | { voice: 'saved' } | { voice: 'singer'; singer: SingerId } | { voice: 'fresh'; wav: Blob | null };

/** Turn whatever the browser recorded into a one-channel, 16-bit .wav. */
async function toWav(recording: Blob): Promise<{ wav: Blob; seconds: number }> {
  const context = new AudioContext();
  try {
    const audio = await context.decodeAudioData(await recording.arrayBuffer());
    const length = Math.min(audio.length, audio.sampleRate * VOICE_MAX_SECONDS);
    // Both ears mixed into one.
    const mono = new Float32Array(length);
    for (let c = 0; c < audio.numberOfChannels; c++) {
      const channel = audio.getChannelData(c);
      for (let i = 0; i < length; i++) mono[i] += channel[i] / audio.numberOfChannels;
    }
    // A .wav is a 44-byte label followed by the samples as whole numbers.
    const view = new DataView(new ArrayBuffer(44 + length * 2));
    const text = (at: number, s: string) => { for (let i = 0; i < s.length; i++) view.setUint8(at + i, s.charCodeAt(i)); };
    text(0, 'RIFF'); view.setUint32(4, 36 + length * 2, true); text(8, 'WAVE');
    text(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
    view.setUint32(24, audio.sampleRate, true); view.setUint32(28, audio.sampleRate * 2, true); view.setUint16(32, 2, true); view.setUint16(34, 16, true);
    text(36, 'data'); view.setUint32(40, length * 2, true);
    for (let i = 0; i < length; i++) view.setInt16(44 + i * 2, Math.max(-1, Math.min(1, mono[i])) * 0x7fff, true);
    return { wav: new Blob([view], { type: 'audio/wav' }), seconds: length / audio.sampleRate };
  } finally {
    void context.close();
  }
}

/** A .wav as base64 text, to send inside the request that starts the song. */
export const wavAsText = (wav: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(',')[1] ?? '');
    reader.onerror = () => reject(new Error('The recording couldn’t be read.'));
    reader.readAsDataURL(wav);
  });

export default function VoicePicker({ onChange }: { onChange: (choice: VoiceChoice) => void }) {
  const [mode, setMode] = useState<'none' | 'singer' | 'saved' | 'fresh'>('none');
  const [singer, setSinger] = useState<SingerId>(SINGERS[0].id);
  // Which singer's sample is playing (one player for all of them).
  const [listening, setListening] = useState<SingerId | null>(null);
  const sample = useRef<HTMLAudioElement | null>(null);
  // Which script to read is shown for a new recording.
  const [script, setScript] = useState(0);
  // The saved voice: null until the server has said whether there is one.
  const [savedAt, setSavedAt] = useState<string | null | undefined>(undefined);
  const [fresh, setFresh] = useState<{ wav: Blob; url: string; seconds: number } | null>(null);
  const [recording, setRecording] = useState(false);
  const [elapsed, setElapsed] = useState(0);
  const [note, setNote] = useState('');
  const [kept, setKept] = useState(false);
  const recorder = useRef<MediaRecorder | null>(null);

  useEffect(() => {
    let stop = false;
    fetch('/api/aria/voice', { cache: 'no-store' })
      .then((res) => (res.ok ? res.json() : { savedAt: null }))
      .then((info: { savedAt: string | null }) => { if (!stop) setSavedAt(info.savedAt); })
      .catch(() => { if (!stop) setSavedAt(null); });
    return () => { stop = true; };
  }, []);

  // Tell the song form whenever the choice changes.
  useEffect(() => {
    onChange(mode === 'fresh' ? { voice: 'fresh', wav: fresh?.wav ?? null } : mode === 'singer' ? { voice: 'singer', singer } : { voice: mode });
  }, [mode, fresh, singer, onChange]);

  // Play a singer's sample, or stop it when it is the one playing.
  const listen = (id: SingerId) => {
    sample.current?.pause();
    if (listening === id) return setListening(null);
    const player = new Audio(`/api/aria/singers/${id}`);
    player.onended = () => setListening((now) => (now === id ? null : now));
    sample.current = player;
    setListening(id);
    void player.play().catch(() => setListening(null));
  };
  // Leaving the singers (or the page) stops the sample.
  useEffect(() => {
    if (mode !== 'singer') {
      sample.current?.pause();
      void Promise.resolve().then(() => setListening(null));
    }
  }, [mode]);
  useEffect(() => () => sample.current?.pause(), []);

  // The clock while recording; it stops by itself at the longest length.
  useEffect(() => {
    if (!recording) return;
    const started = Date.now();
    const timer = setInterval(() => {
      const seconds = (Date.now() - started) / 1000;
      setElapsed(seconds);
      if (seconds >= VOICE_MAX_SECONDS) recorder.current?.stop();
    }, 200);
    return () => clearInterval(timer);
  }, [recording]);

  // Leaving the page while recording lets go of the microphone.
  useEffect(() => () => { if (recorder.current?.state === 'recording') recorder.current.stop(); }, []);

  const record = useCallback(async () => {
    setNote('');
    setKept(false);
    if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined') {
      setNote('This browser won’t let the page use the microphone here. It works on the PC itself (localhost), or over an https address.');
      return;
    }
    let stream: MediaStream;
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio: true });
    } catch {
      setNote('The microphone wasn’t allowed. Allow it for this page in the browser, then press Record again.');
      return;
    }
    const pieces: Blob[] = [];
    const rec = new MediaRecorder(stream);
    rec.ondataavailable = (e) => { if (e.data.size) pieces.push(e.data); };
    rec.onstop = () => {
      stream.getTracks().forEach((track) => track.stop()); // the microphone light goes off
      setRecording(false);
      void toWav(new Blob(pieces, { type: rec.mimeType }))
        .then(({ wav, seconds }) => {
          if (seconds < VOICE_MIN_SECONDS) {
            setNote(`That was too short to go by. Record at least ${VOICE_MIN_SECONDS} seconds.`);
            return;
          }
          setFresh((old) => {
            if (old) URL.revokeObjectURL(old.url);
            return { wav, url: URL.createObjectURL(wav), seconds };
          });
        })
        .catch(() => setNote('The recording couldn’t be read. Please try again.'));
    };
    recorder.current = rec;
    setElapsed(0);
    setRecording(true);
    rec.start();
  }, []);

  const keep = async () => {
    if (!fresh) return;
    setNote('');
    const res = await fetch('/api/aria/voice', { method: 'PUT', headers: { 'Content-Type': 'audio/wav' }, body: fresh.wav }).catch(() => null);
    const data = await res?.json().catch(() => null);
    if (!res?.ok) return setNote(data?.error ?? 'Could not save your voice.');
    setSavedAt(data.savedAt);
    setKept(true);
  };

  const forget = async () => {
    if (!window.confirm('Delete your saved voice? Songs already made with it stay as they are.')) return;
    const res = await fetch('/api/aria/voice', { method: 'DELETE' }).catch(() => null);
    if (!res?.ok) return setNote('Could not delete your saved voice.');
    setSavedAt(null);
    setMode('none');
  };

  return (
    <div className="aria-voice">
      <span className="aria-choice">
        <span className="aria-choice-name" aria-hidden="true">Voice</span>
        <div className="artifact-tabs" role="group" aria-label="Voice">
          <button type="button" aria-pressed={mode === 'none'} onClick={() => setMode('none')}>The model’s own</button>
          <button type="button" aria-pressed={mode === 'singer'} onClick={() => setMode('singer')}>A singer</button>
          <button type="button" aria-pressed={mode === 'saved'} disabled={!savedAt} title={savedAt ? undefined : 'Record a voice and keep it first'} onClick={() => setMode('saved')}>My saved voice</button>
          <button type="button" aria-pressed={mode === 'fresh'} onClick={() => setMode('fresh')}>A new recording</button>
        </div>
      </span>

      {mode === 'singer' && (
        <>
          <p className="aria-hint">Pick who sings. Each is a made-up voice; press Listen to hear a sample. The song is sung with the sound of that voice.</p>
          <div className="aria-singers" role="group" aria-label="Singers">
            {SINGERS.map((s) => (
              <div key={s.id} className="aria-singer" data-chosen={singer === s.id}>
                <button type="button" className="aria-singer-pick" aria-pressed={singer === s.id} onClick={() => setSinger(s.id)}>
                  <span className="aria-singer-name">{s.name}</span>
                  <span className="aria-singer-note">{s.note}</span>
                </button>
                <button type="button" className="aria-singer-listen" aria-label={`${listening === s.id ? 'Stop' : 'Listen to'} ${s.name}`} onClick={() => listen(s.id)}>
                  {listening === s.id ? 'Stop' : 'Listen'}
                </button>
              </div>
            ))}
          </div>
        </>
      )}

      {mode === 'saved' && savedAt && (
        <div className="aria-voice-row">
          {/* The date in the address makes the browser fetch a newly saved voice instead of the old one. */}
          <audio className="aria-player" src={`/api/aria/voice?file=1&at=${encodeURIComponent(savedAt)}`} controls preload="none" />
          <button type="button" className="aria-voice-button" onClick={() => void forget()}>Delete my saved voice</button>
        </div>
      )}

      {mode === 'fresh' && (
        <>
          <p className="aria-hint">
            Press Record and read this aloud, somewhere quiet, in your normal voice (or sing it). Aria listens to how your voice sounds and has the singer of your song sound like it: a likeness, not an exact copy. {VOICE_MIN_SECONDS} to {VOICE_MAX_SECONDS} seconds.
          </p>
          <blockquote className={`aria-script${recording ? ' is-recording' : ''}`}>{VOICE_SCRIPTS[script]}</blockquote>
          <div className="aria-voice-row">
            {recording ? (
              <button type="button" className="aria-voice-button is-recording" onClick={() => recorder.current?.stop()}>
                <span className="aria-voice-dot" aria-hidden="true" /> Stop ({Math.floor(elapsed)} s)
              </button>
            ) : (
              <button type="button" className="aria-voice-button" onClick={() => void record()}>{fresh ? 'Record again' : 'Record'}</button>
            )}
            {!recording && <button type="button" className="aria-voice-button" onClick={() => setScript((n) => (n + 1) % VOICE_SCRIPTS.length)}>Another script</button>}
            {fresh && !recording && <audio className="aria-player" src={fresh.url} controls />}
            {fresh && !recording && (
              <button type="button" className="aria-voice-button" disabled={kept} onClick={() => void keep()}>{kept ? 'Kept as my saved voice' : 'Keep as my saved voice'}</button>
            )}
          </div>
        </>
      )}
      {note && <p className="aria-hint aria-voice-note" role="alert">{note}</p>}
    </div>
  );
}
