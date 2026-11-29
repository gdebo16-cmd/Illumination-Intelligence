// features/aria/server/mp3-cut.ts - cut a stretch out of an .mp3 without making it again.
//
// An .mp3 is a chain of small pieces called frames. Each frame starts with a 4-byte label that says
// how it was packed (and so how long it is in bytes), and holds a fixed number of samples: about
// 1/40 of a second of sound. Trimming is then only a matter of keeping the frames that fall in the
// wanted stretch and writing them out again, untouched. Nothing is decoded or re-encoded, so the
// sound loses no quality and it takes a few thousandths of a second; the price is that a cut lands
// on a frame edge, within about 0.03 seconds of where it was asked for.
//
// Two things sit around the frames in the files ComfyUI saves, and both are dealt with here:
//   - a tag at the very start ("ID3": the title and such). It is left out of the cut.
//   - a first frame that holds no sound, only a note of how many frames and bytes follow ("Xing" or
//     "Info"). Players read the length from it, so a fresh one is written with the new numbers;
//     without it the scrub bar of a trimmed sound would show the wrong length.
//
// This file imports nothing from the app, so it can be tried by itself with `node`.

/** Kilobits a second, by the label's bitrate number. Row 0: MPEG-1 Layer III. Row 1: MPEG-2 and 2.5 Layer III. */
const BITRATES = [
  [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320, 0],
  [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160, 0],
];
/** Samples a second, by the label's version number (0 = MPEG-2.5, 2 = MPEG-2, 3 = MPEG-1) and its rate number. */
const RATES: Record<number, number[]> = { 0: [11025, 12000, 8000], 2: [22050, 24000, 16000], 3: [44100, 48000, 32000] };

interface Frame {
  at: number;
  bytes: number;
  /** How long its sound lasts, in seconds. */
  seconds: number;
  /** Where the "Xing" note would sit inside it: after the label and the frame's own bookkeeping. */
  noteAt: number;
}

/** Read the frame that starts at `at`, or null when what is there is not the start of a Layer III frame. */
function readFrame(data: Buffer, at: number): Frame | null {
  if (at + 4 > data.length || data[at] !== 0xff || (data[at + 1] & 0xe0) !== 0xe0) return null;
  const version = (data[at + 1] >> 3) & 3;
  const layer = (data[at + 1] >> 1) & 3;
  const guarded = (data[at + 1] & 1) === 0; // two extra check bytes follow the label
  const rate = RATES[version]?.[(data[at + 2] >> 2) & 3];
  const kbps = BITRATES[version === 3 ? 0 : 1][data[at + 2] >> 4];
  if (layer !== 1 || !rate || !kbps) return null; // layer number 1 means Layer III
  const padding = (data[at + 2] >> 1) & 1;
  const mono = data[at + 3] >> 6 === 3;
  const samples = version === 3 ? 1152 : 576;
  const bytes = Math.floor(((samples / 8) * kbps * 1000) / rate) + padding;
  const bookkeeping = version === 3 ? (mono ? 17 : 32) : mono ? 9 : 17;
  return { at, bytes, seconds: samples / rate, noteAt: 4 + (guarded ? 2 : 0) + bookkeeping };
}

/** Every frame of an .mp3, in order, with the first one flagged when it is only a note (no sound). */
function readFrames(data: Buffer): { frames: Frame[]; note: Frame | null } {
  let at = 0;
  // The tag at the start says its own length, in four 7-bit numbers.
  if (data.length > 10 && data.toString('latin1', 0, 3) === 'ID3') at = 10 + (((data[6] & 0x7f) << 21) | ((data[7] & 0x7f) << 14) | ((data[8] & 0x7f) << 7) | (data[9] & 0x7f));
  // A few stray bytes before the first frame are stepped over.
  for (let tries = 0; tries < 4096 && at < data.length && !readFrame(data, at); tries++) at++;
  const frames: Frame[] = [];
  for (let frame = readFrame(data, at); frame && frame.at + frame.bytes <= data.length; frame = readFrame(data, frame.at + frame.bytes)) frames.push(frame);
  const first = frames[0];
  const mark = first ? data.toString('latin1', first.at + first.noteAt, first.at + first.noteAt + 4) : '';
  const note = mark === 'Xing' || mark === 'Info' ? frames.shift()! : null;
  return { frames, note };
}

/** How long an .mp3 plays, in seconds, counted from its frames. Null when it holds none. */
export function mp3Seconds(data: Buffer): number | null {
  const { frames } = readFrames(data);
  return frames.length ? frames.reduce((sum, f) => sum + f.seconds, 0) : null;
}

/**
 * The stretch of an .mp3 from `start` to `end` (seconds), as a new .mp3. The cut lands on frame
 * edges, so `seconds` in the answer says how long the result really is. Throws when the file is
 * not an .mp3 this can read, or the stretch holds no sound.
 */
export function cutMp3(data: Buffer, start: number, end: number): { data: Buffer; seconds: number } {
  const { frames, note } = readFrames(data);
  if (!frames.length) throw new Error('That sound’s file could not be read as an .mp3.');
  const kept: Frame[] = [];
  let clock = 0;
  let seconds = 0;
  for (const frame of frames) {
    // A frame is kept when its middle falls inside the stretch: the closest a frame edge can get to each end.
    const middle = clock + frame.seconds / 2;
    if (middle >= start && middle < end) {
      kept.push(frame);
      seconds += frame.seconds;
    }
    clock += frame.seconds;
  }
  if (!kept.length) throw new Error('There is no sound between those two times.');
  const sound = kept.map((f) => data.subarray(f.at, f.at + f.bytes));
  // The note frame: the same label as before (so the same size), emptied, then the new counts written in.
  let head: Buffer | null = null;
  if (note && note.bytes >= note.noteAt + 16) {
    head = Buffer.alloc(note.bytes);
    data.copy(head, 0, note.at, note.at + 4);
    head[1] |= 1; // no check bytes: the emptied frame would not match them
    const at = 4 + (note.noteAt - 4 - ((data[note.at + 1] & 1) === 0 ? 2 : 0));
    head.write('Xing', at, 'latin1');
    head.writeUInt32BE(3, at + 4); // "the two numbers that follow are filled in": frames, then bytes
    head.writeUInt32BE(kept.length, at + 8);
    head.writeUInt32BE(note.bytes + sound.reduce((sum, b) => sum + b.length, 0), at + 12);
  }
  return { data: Buffer.concat(head ? [head, ...sound] : sound), seconds };
}
