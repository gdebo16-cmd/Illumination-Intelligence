# Lumen (formerly Illumination Intelligence): project notes

The suite is called **Lumen** since Project Twilight (2026-11). The folder and GitHub repo keep the old name `Illumination-Intelligence`; don't rename them (the start scripts, supervisor and Tailscale setup point at the path).

Gabriel's suite of local AI apps, all in one Next.js app (`apps/suite`). This file is the project's
memory: what is where, how it runs, and the decisions behind it. Claude Code reads it at the start of
every session, and Umbra's Code tutor reads it before explaining the code. **Keep it current:** when a
change makes something here wrong (a file moves, a decision changes, a feature lands), update this
file in the same change. A wrong note here gets taught as fact.

Gabriel is new to coding. Explain in plain words, in small steps, and define terms the first time.

## The apps

| App | Route | What it does | Its folder |
| --- | --- | --- | --- |
| Umbra | `/umbra` | Chat and Flickers: chat bots with a look, a personality and tools; conversations; tasks; the Code tutor | `apps/suite/features/umbra/` |
| Prism | `/prism` | Pictures and short videos with ComfyUI (FLUX.2 Klein, Wan 2.2), upscaling, background removal, LoRA training | `apps/suite/features/prism/` |
| Astra | `/astra` | Font maker: draw or trace letters | `apps/suite/features/astra/` |
| Aegis | `/aegis` | Scans a repo for messy structure and writes suggestions | `apps/suite/features/aegis/` |
| Halo | `/halo` | Makes Lottie animations from templates, and saves them | `apps/suite/features/halo/` |
| Eclipse | `/eclipse` | Turns a picture into a 3D figure (.glb) with ComfyUI (TRELLIS.2) | `apps/suite/features/eclipse/` |
| Aria | `/aria` | Makes sound with ComfyUI: effects, ambience and instrumental music (Stable Audio 3), songs with singing (ACE-Step 1.5), and sound that fits a video (MMAudio) | `apps/suite/features/aria/` |

The launcher's list of apps is `apps/suite/core/shell/apps.ts`.

## Where things are

Every path in this file is written from the top of the repo. Since Project Twilight step A5 (2026-11-28) each
app lives in one folder under `features/`, and what they share is in `core/`. The old `lib/`, `components/`,
`config/` and `hooks/` folders are gone.

- `apps/suite/features/<app>/`: one app.
  - `components/`: what it draws on screen.
  - `server/`: its server code (and files that code reads, such as Prism's ComfyUI recipes).
  - `config.ts` or `config/`: its settings, readable by both the browser and the server.
  - `plugin.ts`: what it offers the other apps (see "How apps share" below). Not every app has one.
  - `<app>.css`: its styles.
- `apps/suite/features/plugins.ts`: the list of every app's plugin. The one file in `features/` that may import every app.
- `apps/suite/core/`: what every app plugs into.
  - `core/models/`: the one place the app talks to models. `ollama.ts` (local; never call Ollama's address from anywhere else), `claude.ts`, `cloud-model.ts` (Cloud Fish), `cloud-budget.ts` (monthly limits), `catalog.ts` (the chat and coder model lists), `painters.ts` (Prism's picture models), `auto-model.ts`.
  - `core/queue/`: the line for the graphics card (`queue.ts`) and the GPU workers. `core/queue/gpu/comfy-client.ts` is the steps for talking to a ComfyUI (upload, order, wait, pick up) that Prism and Eclipse both use.
  - `core/db/`: `db.ts` makes the SQLite tables (new columns are added with `addColumn`); `user.ts` says who is asking.
  - `core/shell/`: header, launcher, side panel, themes, shared styles and hooks.
  - `core/chat/`: showing messages, photos and documents; chat memory; facts; artifacts.
  - `core/assets/`: the asset index (`assets.ts`): one list of every made thing (picture, video, figure, font) and what each was made from. See "The asset index" below.
  - `core/creators/`: how apps share. `plugin.ts` is the plugin contract and the list of registered plugins; `types.ts` is the shape of a tool; `contract.ts` is a capability (one action a page and a Flicker both call); `approvals.ts` asks the person for an OK; `look-maker.tsx` joins Halo's look maker to Umbra.
- `apps/suite/app/`: routes only. `app/(apps)/<app>/page.tsx` is a page that shows a component from `features/`;
  `app/api/<app>/` is the server addresses the pages call. `app/globals.css` lists the stylesheets, in order.
- `apps/suite/data/`: the SQLite databases. Not in git.

### How apps share (the plugin contract, Project Twilight Phase B, 2026-11-28)

The rule: **an app in `features/` imports from `core/` and from itself, never from another app, and `core/`
imports from no app.** It is true everywhere now, and ESLint keeps it true (`no-restricted-imports` in
`apps/suite/eslint.config.mjs`; run `npx eslint features core` in `apps/suite`). Two places may import any app:
`apps/suite/app/` (the routes) and `apps/suite/features/plugins.ts`.

When one app needs something another app has, it asks core, and core hands over what the owning app plugged in:

- Each app says what it offers in `apps/suite/features/<app>/plugin.ts` (a `Plugin`, defined in
  `apps/suite/core/creators/plugin.ts`): tools for Flickers by tool id (`toolGroups`), lists for the
  `list_creations` tool (`shelves`), the person's pictures (`pictures`, from Prism), approval cards (`approvals`, from Umbra).
- `apps/suite/features/plugins.ts` lists the plugins, and `apps/suite/instrumentation.ts` registers them when the
  server starts. A new or changed plugin needs the server restarted.
- Umbra's `toolsFor()` (`apps/suite/features/umbra/server/tools.ts`) adds every plugin's tools to Umbra's own.
  So `make_image` and `edit_image` live in `apps/suite/features/prism/server/capabilities.ts`, and the Eclipse and
  Blender tools in `apps/suite/features/eclipse/server/flicker-tools.ts`.
- To let Flickers use a new app: write its `plugin.ts` and add it to `features/plugins.ts`. If it needs a new tool
  id, add that to `BOT_TOOLS` in `apps/suite/features/umbra/config/umbra.ts`. Nothing else in core or Umbra changes.
- On screen, a page in `app/` may put one app's component inside another's. `/umbra/looks/new` puts Halo's
  `LookMaker` inside Umbra's `FlickerLookHost`; they meet through `apps/suite/core/creators/look-maker.tsx`.

### The asset index (Project Twilight step B1, 2026-11-28)

The plan and the contract it follows are in `docs/twilight/` (`twilight-plan.md`, `twilight-contract.md`, and
`twilight-status.md` for where things stand). Read them before changing anything about assets or plugins. That folder is
kept out of git (`.gitignore`): the documents name the people who use the app, and the GitHub repo is public.
Never add it, or anyone's name, to a commit.

- An **asset** is one made thing. `apps/suite/core/assets/assets.ts` keeps two tables, `Asset` (id, whose, type,
  which creator, who made it, title, state, when) and `AssetLink` (parent, child, relation such as `edit`,
  `upscale`, `cutout`, `animate`, `smooth`, `to_3d`).
- The index is laid **over** each creator's own tables; it replaces none of them. An asset's id is the id its
  creator gave it. The recipe (prompt, seed, settings) stays with the creator.
- A creator never writes to the index. Its `plugin.ts` has `assets(userId)`, which reports what that person has
  there now, and `syncAssets()` brings the index in step whenever it is read. To add a creator's things to the
  index, give its plugin `makes` and `assets`.
- Only the index knows who made an asset. A tool a Flicker uses calls `madeByFlicker()` after the creator saves.
- `GET /api/assets` lists a profile's assets; `GET /api/assets?id=<id>` gives one with its parents, children,
  recipe and preview address; `GET /api/assets/<id>/file` gives its original file. The recipe and the file come
  from the owning plugin's `recipe` and `files`.
- The **Library** (`/library`, `apps/suite/core/assets/Library.tsx`) shows the index: the latest of each chain
  by default, and an opened asset shows what it came from and what was made from it.
- The screen half of a plugin is `features/<app>/plugin-view.tsx`: a `Preview` component and `openUrl`
  (`apps/suite/core/creators/views.tsx`). `apps/suite/features/views.tsx` lists them and wraps the app in
  `app/(apps)/layout.tsx`; anything that draws an asset calls `useCreatorView(plugin)`. Prism, Eclipse and Astra
  open on an asset at `/<app>?asset=<id>`.
- Halo saves animations in its own table (`apps/suite/features/halo/server/animations.ts`, the Save button), so
  they are assets. Astra's Flicker tools (`start_font`, `draw_character`) are in
  `apps/suite/features/astra/server/capabilities.ts`; Eclipse's four are capabilities built from
  `apps/suite/features/eclipse/server/flicker-tools.ts`.
- A plugin's `capabilities` are the things it can do. One with a `group` reaches Flickers as a tool under that
  tool id (Prism's `make_image` and `edit_image`). A capability's result lists the `assets` it made.

### Umbra in more detail (`apps/suite/features/umbra/server/`)

- `apps/suite/features/umbra/server/bots.ts`: Flickers and their chats. A bot of kind `'tutor'` is a Code tutor project, not a Flicker.
- `apps/suite/features/umbra/server/tools.ts`: Umbra's own tools, by tool id (`apps/suite/features/umbra/config/umbra.ts` lists the ids), plus the ones other apps plug in (see "How apps share").
- `apps/suite/features/umbra/server/agent.ts`: the loop that lets a model call tools, round after round, until it answers.
- `apps/suite/features/umbra/server/runs.ts`: runs a chat reply in the background, so it keeps going if the page closes. `stopRun()` stops one (the square button in a Flicker's chat while it works, `POST /api/umbra/bots/<id>/run/stop`): the reply ends with "Stopped." and the steps it had finished, a local model stops writing, no further tool starts. A tool already running finishes by itself. Jobs the Flicker handed to other Flickers during that reply are stopped with it (`handedOffJobs`), and a stopped job posts no result back; a job from an earlier reply keeps going.
- `apps/suite/features/umbra/server/tutor.ts`: the Code tutor: read-only tools, the learning log, and its instructions.
- `apps/suite/features/umbra/server/code.ts`: the reading tools (and the parked Code helper's edit tool), kept inside one folder.
- `apps/suite/features/umbra/server/tasks.ts` and `scheduler.ts`: scheduled tasks.
- `apps/suite/features/umbra/server/threads.ts`: a Flicker's threads, separate conversations besides its main chat. A message's `thread_id` (empty for the main chat), the chat key `umbra:<bot id>:<thread id>` and a run's thread all come from here. The API has them (`/api/umbra/bots/<id>/threads`, and `?thread=` on the messages and chat addresses). A Flicker's chat page lists them in its side panel and opens one at `/umbra/<bot id>?thread=<thread id>` (`BotChat.tsx`, `BotChatWithThread.tsx`).
- `apps/suite/features/umbra/components/Artifacts.tsx`: the Artifacts page (`/umbra/artifacts`), a gallery (2026-11-28): tabs by kind, search, a sort menu that can also narrow to one Flicker, a grid/list switch, and a "Make something new" row whose tiles open a Flicker's chat at `/umbra/<bot id>?ask=<words>` with the words typed in, not sent (`BotChatWithThread.tsx` reads `ask`). Every artifact card, in chats too, is `ArtifactThumb` in `apps/suite/core/chat/documents.tsx`: two stacked pages that fan apart under the pointer. Its sheets use the class `document-leaf`; `document-page` is the open document in the side panel, so don't reuse that name. The list from `apps/suite/core/chat/artifacts.ts` carries a short `preview` of each artifact for the front page.
- React component artifacts and their libraries (2026-11-28): a component runs in a sandboxed frame built by `reactPage()` in `apps/suite/core/chat/documents.tsx`. One that imports only `react`, `react-dom` or `lucide-react` runs from this PC alone (the files in `apps/suite/vendor/artifact-runtime/`). One that imports anything else (`three`, `@react-three/fiber`, `@react-three/drei`, `lottie-react`, `framer-motion`, `recharts`, …) has those libraries fetched from the internet (esm.sh) as it opens, so it needs a connection. The frame's React is 18, so `LIBRARY_VERSIONS` there holds React-tied libraries at their React 18 releases (fiber 8, drei 9); add a line there when a library needs a fixed version. A component must be one file: `./other-file` imports can't work. `apps/suite/core/chat/prompts.ts` tells the models all this.
- `apps/suite/features/umbra/server/primary.ts`: each profile's primary Flicker, picked on the Flickers page. It is the one that will follow the person around the suite, and its chat has taken over from Lumen chat: `/lumen` opens it once a primary is picked, and its chat page has a quick model switch. The older Lumen page and conversations are still at `/lumen?classic=1` (Project Twilight, step A4).
- `apps/suite/features/umbra/server/lumen-import.ts`: copies a profile's Lumen conversations into threads of its primary Flicker, with their summaries and saved exchanges (`POST /api/umbra/primary/import`). Each conversation is copied once; the Lumen tables are only read.

## Decisions to remember

- **Online spending has a page (2026-11-28).** `/umbra/spending` shows the three monthly pots (Claude, Cloud Fish,
  Prism's cloud models) from `apps/suite/core/models/cloud-budget.ts`, and lets a limit be changed.
- **Claude is a model Flickers can use (2026-11-28).** `apps/suite/core/models/claude.ts` takes the same request
  the local Ollama takes, rewrites it for Anthropic's Messages API and hands the reply back in Ollama's format,
  so `features/umbra/server/agent.ts` needs no special handling. Two models are offered (`claude-sonnet-5-5`,
  `claude-haiku-5-5`), only when a Flicker is set to one by name. Spending is tallied in its own pot
  (`core/models/cloud-budget.ts`, "claude", $100 a month by default: the API credit that comes with Gabriel's Claude
  plan). Needs `ANTHROPIC_API_KEY` in `apps/suite/.env`, which Gabriel adds himself. It works
  against the real service (tested 2026-11-28 with both models and a tool call).
- **Refract was removed (2026-11-28).** The VirtualBox workshop, its pages, its Flicker tools (`refract_*`), the
  repo dropdown and the GitHub pull-request code are gone; it had been used once. The virtual machine itself is
  still on the PC in VirtualBox (about 9.5 GB) until Gabriel deletes it. `check_page` now opens localhost pages only.
- **The Lumen chat app was removed (2026-11-28).** Chat is the primary Flicker's chat in Umbra. `/lumen` only
  redirects there. Picking a primary copies that profile's old Lumen conversations into its threads and moves
  their artifacts (`features/umbra/server/lumen-import.ts`). The old `Conversation` and `Message` tables are kept, unread,
  as a backup. "lumen" is still the id of the suite's base color theme and of the home-screen icons.
- **Teams were removed (2026-11-28).** Nobody had made one, and a Flicker can already hand a job to
  another Flicker from its own chat (`delegate_to_flicker` in `apps/suite/features/umbra/server/runs.ts`). An older
  database still has the empty tables `UmbraTeam`, `UmbraTeamMember` and `UmbraTeamMessage`.
- **Coding left the everyday Flickers (2026-11-17).** The Code helper, Refract workshop and Prod control
  are *parked*: hidden from the Flicker form, code kept (`PARKED_TOOL_IDS` in `apps/suite/features/umbra/config/umbra.ts`).
  Coding help is now the **Code tutor** (`/umbra/tutor`), which only reads and explains. Small local
  models explain one piece of code well but lose the thread on long editing jobs.
- **Three kinds of memory.** Facts about Gabriel are shared by Flickers with Memory on
  (`apps/suite/core/chat/memory.ts`). Each chat keeps a running summary (`apps/suite/core/chat/chat-memory.ts`). The Code tutor keeps a
  learning log per project (what Gabriel understands, what is still fuzzy), apart from the shared facts.
- **One graphics card is shared** by Ollama and ComfyUI. Jobs wait their turn in `apps/suite/core/queue/queue.ts`.
- **Eclipse runs on ComfyUI, not its own program (2026-11-24).** TRELLIS.2 is built into ComfyUI 0.34+,
  so 3D figures use the same queue and machines as Prism. The recipe (`apps/suite/features/eclipse/server/figure-workflow.json`)
  is ComfyUI's own template, converted by ComfyUI. The 3D viewer is one file in `apps/suite/public/vendor/`.
  Setup and model files: `docs/eclipse.md`.
- **Aria makes sound with ComfyUI too (2026-11-28, Project Twilight step B3).** Stable Audio 3 medium is built
  into ComfyUI 0.44, so sounds wait in the same line for the graphics card as pictures. The recipe is
  `apps/suite/features/aria/server/sound-workflow.json`: ComfyUI's own template, written by hand in the form the
  app sends (eight boxes). "Expand my description" adds three boxes that have a small language model rewrite
  the description first, with the template's own instructions (`sound-prompts.json`). Model files, in ComfyUI's
  `models` folder: `checkpoints/stable_audio_3_medium.safetensors`, `text_encoders/t5gemma_b_b_ul2.safetensors`,
  and for expanding `text_encoders/qwen3.5_2b_bf16.safetensors`. A 5 second clip takes about 6 seconds.
- **Aria sings with a second model (2026-11-29).** The kind "Song" uses ACE-Step 1.5 (also built into ComfyUI),
  from a style, lyrics, a speed and a mood. Its recipe is `apps/suite/features/aria/server/song-workflow.json`, with
  the same box numbers as the sound recipe, so `sounds.ts` treats both alike. Speed becomes beats a minute and mood
  a major or minor key (picked by the seed) in `startSound()`; the lists are in `apps/suite/features/aria/config.ts`.
  Empty lyrics are sent as `[instrumental]`. One model file: `checkpoints/ace_step_1.5_turbo_aio.safetensors`
  (9.3 GB). A 30 second song takes about 8 seconds. A song may be up to 240 seconds; other sounds 120.
- **A song can be sung with a recorded voice (2026-11-29).** In the Song form, "Voice" offers the model's own, "My
  saved voice" (one .wav per profile in `apps/suite/data/aria/voices/`, `apps/suite/features/aria/server/voices.ts`,
  `/api/aria/voice`) or "A new recording" (`apps/suite/features/aria/components/VoicePicker.tsx`, which turns the
  browser's recording into a .wav before sending it). The song recipe then gets three more boxes (11 Load Audio,
  12 VAE Encode Audio, 13 ComfyUI's "Set Reference Audio", which ComfyUI marks experimental); see `buildWorkflow()`
  in `sounds.ts`. It gives a likeness of the voice, not a copy. A browser only allows the microphone on localhost
  or https. Each recording used is also copied into ComfyUI's `input` folder and stays there. Flickers: `make_sound`
  with `my_voice: true` uses the saved voice.
- **Aria makes sound for a video with an add-on (2026-11-29).** The kind "For a video" has MMAudio watch a video
  from the asset index (so far Prism's) and make sound that fits; the result is a sound (.mp3) and the video with
  the sound on it (.mp4), linked to the video in the Library (relation `sound`). Unlike everything else, MMAudio is
  NOT built into ComfyUI: it is the add-on `ComfyUI\custom_nodes\ComfyUI-MMAudio` (kijai), which added 23 Python
  packages to ComfyUI's own Python (the lists from before and after are `pip-before-mmaudio.txt` and
  `pip-after-mmaudio.txt` in the ComfyUI folder). Its files are in `ComfyUI\models\mmaudio\`. The model is for
  personal use only (CC-BY-NC). Three things learned the hard way, all in
  `apps/suite/features/aria/server/video-sound-workflow.json` and `sounds.ts`: the add-on's "fp16" setting fills the
  whole graphics card and takes minutes, so the recipe says "bf16" (about 15 seconds for a 5 second video); the
  frames are shrunk before the add-on sees them; and ComfyUI's memory is cleared first, because the add-on does
  not ask ComfyUI for room. Videos longer than 30 seconds get sound for their first 30. The video with sound is
  an asset of its own (type `video`, creator Aria): its id is the sound's id with `-video` on the end
  (`videoAssetId` and `fromAssetId` in `apps/suite/features/aria/config.ts`). A finished video in Prism has an
  "Add sound" button, which opens `/aria?video=<id>` with that video picked.
- **A new app needs three pictures** in `apps/suite/public/brand/` named after its id: the banner (`<id>.png`,
  2560×300), the icon (`icons/<id>.png`, 192×192, see-through) and the header mark (`cutouts/<id>.png`, about
  1600×700, see-through, symbol and name). Then an entry in `apps/suite/core/shell/apps.ts`.
- **If nothing can be made and ComfyUI's `/system_stats` answers 500** with "CUDA error: unknown error", ComfyUI
  has lost the graphics card (seen 2026-11-28). The app then treats this PC's ComfyUI as offline. Since 2026-11-29
  it says so ("ComfyUI on Raider isn't answering", `noWorkerMessage` in `apps/suite/core/queue/gpu/router.ts`); before,
  with the other PC on, it wrongly said the model files weren't downloaded. Close ComfyUI's window and start
  `run_nvidia_gpu.bat` again.
- **Every page sits in the app frame (`AppShell`), or it cannot scroll (2026-11-29).** `html` and `body` never
  scroll; the frame gives the page a fixed height to scroll inside and the gap below a phone's status bar. The
  Library was built without it and could not be scrolled at all on a PC (an iPhone scrolled it by a quirk, and
  stuck). A page that belongs to no single app uses `appId="lumen"` (`SUITE` in `apps/suite/core/shell/apps.ts`):
  Lumen's mark, not in the launcher. A dialog over such a page goes in AppShell's `overlays`, not inside `main`.
- **"Hover" looks are for a mouse only.** On a touch screen a hover look sticks to the last thing touched, so
  lifts and fans go inside `@media (hover: hover)` (or are undone in `@media (hover: none)`), as in
  `apps/suite/core/assets/library.css` and the end of `apps/suite/core/chat/artifacts.css`.
- **Eclipse's edits and exports use Blender (2026-11-24).** Blender runs without its window
  (`apps/suite/features/eclipse/server/blender.ts` starts it; `apps/suite/features/eclipse/server/blender/figure_tools.py` does the work).
  An edit makes a NEW figure (`mode = 'edit'`); exports (STL for printing, USDZ, FBX, OBJ zip) live in
  `apps/suite/features/eclipse/server/exports.ts`. Blender uses the processor, so it has its own one-at-a-time line, not the GPU queue.

## Running it

- `npm run dev` (port 3001) while working on the code; changes to pages show up straight away.
  Changes to server code (`core/`, `features/*/server/`) that the server has already loaded do NOT show up: the old
  code keeps running, even though routes that call it are new (seen 2026-11-28 with `features/umbra/server/bots.ts` and
  `features/umbra/server/primary.ts`). Stop the dev server and start it again after changing server code. Saving a change
  to `apps/suite/next.config.ts` also makes it restart itself.
- The live app (port 3000) is what the phone uses. Run it ONLY through `suite.cmd` in the top folder
  (`tools/suite/suite.ps1`): `suite status`, `start`, `stop`, `restart`, `rebuild`, `rollback`.
  After code changes: `suite rebuild`. It builds into `.next-a` or `.next-b`, whichever is not live,
  then switches, so the running app is never built over and a failed build changes nothing.
  The same thing from a phone: the "Rebuild the live app" button at `/umbra/rebuild`.
  A supervisor (started at sign-in, also in `suite.ps1`) restarts the app if it stops. It never builds.
  Do not use `npm run prod`, `start-prod.cmd` or `rebuild-prod.cmd` for the live app: they build over
  the running app and fight the supervisor.
- Needs Ollama running. Prism needs ComfyUI. Web search needs Docker Desktop (`npm run search`).
- Check the code with `npx tsc --noEmit` in `apps/suite`.

## Rules

- Never read or write `.env` files or keys. Never commit without being asked.
- Plain, friendly wording in the app; no jargon in what users see.
