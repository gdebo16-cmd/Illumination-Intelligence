// tools/aria/make-singers.mjs - makes the sample clips for Aria's ready-made singers.
//
// Each singer in apps/suite/features/aria/config.ts (SINGERS) has a `sample`: a description of a voice.
// This has the song model (ACE-Step, in ComfyUI) sing a few lines in that voice with no instruments,
// and saves the clip as apps/suite/features/aria/server/singers/<id>.mp3. Aria plays the clip as the
// singer's sample, and hands it to the song model as "the voice to sing with". The voices are made up
// by the model: nobody real.
//
// Run it from the top of the repo, with ComfyUI running, after adding or changing a singer:
//   node tools/aria/make-singers.mjs            (makes the ones that are missing)
//   node tools/aria/make-singers.mjs wren       (makes that one again)
// Node reads the .ts settings file directly (Node 24 does).

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SINGERS } from '../../apps/suite/features/aria/config.ts';

const url = process.env.COMFY_URL ?? 'http://127.0.0.1:8188';
const suite = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', '..', 'apps', 'suite');
const folder = path.join(suite, 'features', 'aria', 'server', 'singers');
const recipe = JSON.parse(fs.readFileSync(path.join(suite, 'features', 'aria', 'server', 'song-workflow.json'), 'utf8'));
const SECONDS = 20;
// Plain lines with open vowels, so the clip shows the voice and not the words.
const LYRICS = '[verse]\nOh, the morning light is rising\nOver hills of green and gold\nI will sing until the evening\nEvery story I was told';

async function make(singer, index) {
  const workflow = structuredClone(recipe);
  const seed = 7000 + index;
  Object.assign(workflow['3'].inputs, { tags: singer.sample, lyrics: LYRICS, seed, bpm: 84, duration: SECONDS, keyscale: 'C major' });
  workflow['5'].inputs.seconds = SECONDS;
  workflow['6'].inputs.seed = seed;
  const res = await fetch(`${url}/prompt`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ prompt: workflow }) });
  if (!res.ok) throw new Error(`ComfyUI would not take the job: ${await res.text()}`);
  const { prompt_id: ticket } = await res.json();
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    const job = (await (await fetch(`${url}/history/${ticket}`)).json())[ticket];
    if (!job) continue;
    if (job.status.status_str !== 'success') throw new Error(`${singer.id} failed: ${JSON.stringify(job.status.messages.at(-1)).slice(0, 400)}`);
    const saved = job.outputs['8'].audio[0];
    const clip = await fetch(`${url}/view?${new URLSearchParams({ filename: saved.filename, subfolder: saved.subfolder, type: saved.type })}`);
    fs.writeFileSync(path.join(folder, `${singer.id}.mp3`), Buffer.from(await clip.arrayBuffer()));
    console.log(`${singer.name}: saved ${singer.id}.mp3`);
    return;
  }
}

fs.mkdirSync(folder, { recursive: true });
const asked = process.argv.slice(2);
for (const [index, singer] of SINGERS.entries()) {
  const wanted = asked.length ? asked.includes(singer.id) : !fs.existsSync(path.join(folder, `${singer.id}.mp3`));
  if (wanted) await make(singer, index);
}
