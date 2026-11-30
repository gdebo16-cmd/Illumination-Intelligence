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
| Aria | `/aria` | Makes sound with ComfyUI: effects, ambience and instrumental music (Stable Audio 3), songs with singing (ACE-Step 1.5), and sound that fits a video (MMAudio); a soundboard at `/aria/soundboard` | `apps/suite/features/aria/` |
| Eos | `/eos` | The drawing board: plan an app's pages before it is built. Regions on a 12-column grid, each holding a stack of typed parts; a clickable preview and a build brief are written from the plan | `apps/suite/features/eos/` |

| Aether | `/aether` | Vector and icon maker (2026-11-29): shapes, lines and a freehand pen on a 512 square canvas, with the SVG code written from the drawing | `apps/suite/features/aether/` |

The launcher's list of apps is `apps/suite/core/shell/apps.ts`.

Aether in short: a drawing is data (`features/aether/config.ts`): `cleanDrawing()` is the one gate, `shapeMarkup()` the one
place that says how a shape is drawn (React, a dragged shape and `toSvg()` all use it). Table `AetherDrawing`
(`features/aether/server/drawings.ts`), `/api/aether/drawings`, and `/api/aether/drawings/<id>/svg` for the picture. In
`components/Aether.tsx`, between `down()` and `up()` no state is set: a shape being drawn is an element made by hand in
the draft layer, a moved one gets a `transform` by hand. A drawing is an asset of type `vector` (Library tab "Drawings").
Step 2 has begun (2026-11-29): resize handles (`handlesOf()`, `resized()`; a pulled shape is redrawn by hand with
`drawByHand()`, which uses `shapeMarkup()`), Duplicate, and Undo/Redo. Every change goes through `change()`, which keeps
the drawing as it was in `past` (100 steps; a stream of one sort of change, such as a colour being dragged, is one step);
`step()` puts one back. Undo is forgotten when another drawing is opened. More shapes (same day): triangle, diamond,
hexagon, star and arrow are corners inside a unit box (`POLYGONS` in `config.ts`), so each is its box (x, y, w, h) and
moves and resizes like a rectangle; to add one, add its corners there and its name to `SHAPE_KINDS`. The pen keeps its
points as fractions of its box (`points`, made by `penFrom()`, drawn by `pathThrough()`), so a stroke moves and resizes
too. A line and a pen stroke are "open" (`isOpen()`): no fill, always an outline, and an unseen wide band under them to
catch a finger. Aether is in the launcher with a STAND-IN mark drawn by `tools/brand/make-aether-brand.cjs` (three
aurora arcs and a curve's handle; give it a real mark's .png to replace it, then raise `BRAND_VERSION`); its theme is
washed green and blue (`[data-theme="aether"]`). Each shape has three dials: `blur` (the whole shape), `soft` (a glow of
its own colours around it; the shape stays crisp) and `opacity`. Blur and softness are SVG filters: `filterDefs()` in
`config.ts` writes one `<filter>` per pair in use (id `ae-<blur>-<soft>`, both whole numbers from the gate) for the
page's `<defs>` and for `toSvg()` alike. A filter's room is given in canvas units, not as a share of the shape, or a
level line (no height) would vanish. Step 2 was finished the same day; `features/aether/edit.ts` holds the sums used
while something is dragged (handles, resizing, snapping), with no React in it:
- **Selection is a list** (`selected: string[]`). One shape selected shows its handles; several move, restyle, duplicate
  and delete together. Dragging across empty canvas draws a selecting box (by hand) and picks what it touches.
- **Groups**: a shape's `group` is an id shared by its group ("" for none). Picking one of a group picks all of it. The
  gate clears a group of one. A group has no handles: ungroup to resize or turn its shapes.
- **Turning**: `rotate` in degrees about the shape's middle (`turnOf()` writes the SVG `transform`; the outline wears the
  same one). The dot above a shape turns it. `resized()` keeps the opposite corner still on the canvas even when the
  shape is turned. A line is never turned. While a shape is moved by hand its own `transform` is kept after the
  `translate(...)` and put back on lifting.
- **Curves**: a line is always drawn as a `<path>`. Its `bx, by` say how far its middle is pulled from straight; the
  middle dot (handle `c`) sets them, and the curve passes through that point.
- **Blends**: `blend` is a second colour ("" for none) and `blendAngle` its direction as seen on the canvas (the shape's
  turn is taken off). A shape blends its fill; a line or pen stroke blends its stroke along its length. `gradientOf()`
  gives one `<linearGradient id="ag-<shape id>">` in canvas units, updated by hand with the shape (`drawByHand()`).
- **Text**: kind `text`. Its box says how big: `h` is the letter size and the words are fitted to `w` (`textLength`), so
  it resizes by its corners like any shape. The page measures the words (`widthOf()`) when they change; the server never
  needs to. `toSvg()` escapes the words, the only free text in a drawing. A downloaded file shows the typeface only
  where that typeface is installed (`FONTS` lists fallbacks).
- **Snapping** (the Snap switch, on to begin with): a point catches on other shapes' edges and middles and the canvas's
  (`linesOf()`), within 6 units, showing a guide line; otherwise on an 8-unit grid. A moved box catches by its left,
  middle or right. Turning catches every 15 degrees. A tap moves nothing, not even onto the grid.
Still to come: step 3 (reading an .svg in, export as .png) and step 4 (Flicker tools). Steps 3 and 4 (curves and code in, Flicker tools) are in `docs/twilight/twilight-status.md`.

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
- Renaming and deleting go through the index but are done by the creator (2026-11-29): a plugin's `rename` and
  `remove` (and `removalNote`, a line for the person about anything else that goes with it). `renameAsset()` and
  `deleteAsset()` in `assets.ts` call them. Every creator has both. A picture, video or sound keeps its prompt
  (that is its recipe); its new name is a `title` column beside it, and the plugin reports `title || prompt`.
  `deleteAsset()` asks nobody: whoever calls it must already have the person's OK.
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
  `apps/suite/features/astra/server/capabilities.ts`; Eclipse's five are capabilities built from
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
- **An online model reads far more of a chat than a local one (2026-11-29).** `botHistoryBudget()` in
  `apps/suite/features/umbra/server/agent.ts` gives a Flicker on Claude or Cloud Fish `cloudHistoryChars()`
  (from `CLOUD_HISTORY_CHARS` in `core/models/catalog.ts`) instead of the sum for a local window. Before, the
  local sum was used for every model: with 40 tools it came to the floor of 2,000 characters, so a Flicker on
  Claude read nothing of its chat after any reply longer than that, and the summary was rewritten every turn
  by the small local model, which dropped what came before. `fitHistory()` (`core/chat/chat-memory.ts`) now
  puts a message that doesn't fit in with its middle cut out, never leaving the history empty.
  The budget a chat is folded by must be the one it is read by: both use the Flicker's own model setting.
- **A local Flicker is shown only the tools a message needs (2026-11-29).** `features/umbra/server/tool-finder.ts`
  sorts a Flicker's tools into bundles (one per app from its plugin, plus Umbra's own by tool id) and, for a
  local model, describes up front only the bundles the message names, the ones the few messages before it
  named, and a few small everyday ones, up to `UP_FRONT_CHARS` (10,000 characters; with every tool it was
  32,500). The rest wait behind `find_tools`; a tool called without being described still runs and is
  described from then on. `KNOWN` there holds each bundle's menu line and the words that mean it is wanted:
  **a new app's tools need a line there** to load by themselves (without one they still work, through
  `find_tools`). `botHistoryBudget()` counts only what is shown (`shownToolChars()`): a local Flicker with
  every tool reads about 3,500 characters of chat with thinking on, 6,000 with it off, in the 16,384 window.
  Local models up to 10 GB on disk (gemma4:12b, qwen2.5-coder:7b) now get the 32,768 window
  for every Flicker, not only coders (`numCtxFor()` in `agent.ts`), which by the same sum is roughly 24,000
  characters of chat. Measured on the card: doubling the window cost 230 to 350 MB, with Ollama's
  `OLLAMA_FLASH_ATTENTION=1` and `OLLAMA_KV_CACHE_TYPE=q8_0` set (they are, in the Windows user settings).

- **Two local models are left (2026-11-29).** gemma4:12b (Big Brain Fish) does all local chat, what Auto picks,
  and the background work around online chats (`BACKGROUND_MODEL`: memory, local summaries, Aria's lyrics,
  Halo's settings). qwen2.5-coder:7b (Pond Fish) is the default for quick creative code. Removed: qwen3.5:9b
  (Small Town Fish) and the three heavy ones (gpt-oss:20b, devstral-small-2:24b, qwen3-coder:30b), which no
  Flicker was set to. A Flicker still set to a removed model is moved to gemma4:12b when the database opens
  (`RETIRED_BOT_MODELS` in `core/models/catalog.ts`). nomic-embed-text stays: recall and memory search need it. Online models get
  every tool. Because of this the Flicker form no longer asks which tools: a Flicker has all of them, and
  the switches are folded away under "Choose tools yourself" (`BotForm.tsx`).
- **An online model sees what it makes (2026-11-29).** `core/chat/made-pictures.ts`. After a round of tools the
  agent shows an online model that can see the picture a tool made (a picture among the result's `assets`, or
  the result's `look`: `look_at_figure` gives one), as a message only the model gets. And when a message comes
  in, Claude is shown what its last three replies showed the person, up to three pictures: pictures its tools
  made and SVG drawings it wrote, drawn by `sharp`. Those are sent as a `passing` message, for that request
  only; `core/models/claude.ts` marks the part before it for reuse so the chat is still read at the low price.
  Local models are not shown pictures (one is about a tenth of their window). Not done for videos, sounds or
  React artifacts.
- **An online chat's summary is written online (2026-11-29).** `foldSummary()` in `core/chat/chat-memory.ts`
  has a writer: the chat's own local model for a local chat; for a Claude chat Claude Haiku, for Cloud Fish its
  everyday model (longer summaries, up to 6,000 characters), falling back to the local model if that fails.
  Tool results for an online model are no longer cut to a share of the local window (`CLOUD_ROUND_TOOL_CHARS`
  in `agent.ts`).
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
  12 VAE Encode Audio, 13 our own add-on box `AriaVoiceTimbre`); see `buildWorkflow()` in `sounds.ts`. It gives a
  likeness of the voice, not a copy. A browser only allows the microphone on localhost or https. Each recording
  used is also copied into ComfyUI's `input` folder and stays there. Flickers: `make_sound` with `my_voice: true`
  uses the saved voice. A new recording shows a script to read aloud (`VOICE_SCRIPTS` in `features/aria/config.ts`).
- **The voice box is our own ComfyUI add-on (2026-11-29).** `apps/suite/features/aria/server/comfy-node/aria_voice.py`
  is the source; a copy must be in each ComfyUI's `custom_nodes` folder (it is in both on the Raider; NOT yet on the
  Alienware), and ComfyUI restarted after it changes. ComfyUI's own "Set Reference Audio" was used first and made a
  COVER: with it ComfyUI drops the song's plan (the audio codes) and follows the recording's tune. Our box keeps
  the plan and swaps only the model's "reference" (30 seconds of silence by default) for the clip, repeated to 750
  frames. Measured: a song made with it keeps the tune of the same song made without a voice. The queue only sends
  such a song to a machine that has the box (`boxes` in a job's needs, `OUR_BOXES` in `core/queue/gpu/health.ts`).
- **Ready-made singers (2026-11-29).** "A singer" in the Voice choice: six made-up voices (`SINGERS` in
  `features/aria/config.ts`), each a 20 second clip in `apps/suite/features/aria/server/singers/<id>.mp3`, used
  through the same voice box. `node tools/aria/make-singers.mjs` (from the top folder, ComfyUI running) makes the
  clips with the song model itself. Flickers: `make_sound` with `singer`.
- **Aria's page shows one sound (2026-11-29).** The newest, or the one picked in its side panel, which lists the
  latest five, "View library" and the soundboard. The lyric writer (`features/aria/server/lyrics.ts`,
  `/api/aria/lyrics`) has a local model write a song's words from a theme. Music has a "Made with" choice: the
  sound model, or the song model without singing (`MUSIC_MAKERS`; steadier, more like a band).
- **Best quality for sounds (2026-11-29).** The Quality choice (Fast or Best) for effects, ambience and music made
  with the sound model. Best is the full model, `checkpoints/stable_audio_3_medium_base.safetensors` (9.2 GB), run
  as ComfyUI's own template runs it: 50 passes, cfg 7 (`BEST` in `features/aria/server/sounds.ts`). A 20 second
  clip took 9 seconds. Songs and sound for a video have no such choice. Flickers: `make_sound` with `quality`.
- **Flickers can look at fonts and make animations (2026-11-29).** Astra: `read_font`, `preview_font` (a picture in
  the chat, drawn by `features/astra/server/preview.ts`, `/api/astra/fonts/<id>/preview`) and `export_font`
  (a .ttf link). Halo: `make_animation`, `show_animation` and `edit_animation`
  (`features/halo/server/capabilities.ts`), which have the local model pick Halo's settings and build the Lottie
  on the server the way the page does. `/library?asset=<id>` opens the Library on one thing.
- **Flickers can rename and delete made things (2026-11-29).** `rename_asset` and `delete_assets` in
  `apps/suite/core/creators/library.ts`, given with the creator, make_image and eclipse tool ids
  (`apps/suite/core/creators/index.ts`). Deleting (up to 20 at once) always shows an approval card that names each
  thing (`askFirst` in `core/creators/approvals.ts`); nothing goes until the person presses Approve. There are no
  folders or tags anywhere in the suite yet, so "organize" is renaming and deleting for now.
- **A sound can be trimmed (2026-11-29).** `trim_sound` for Flickers and `POST /api/aria/sounds/<id>/trim`
  (`trimSound()` in `features/aria/server/sounds.ts`). The trimmed stretch is a NEW sound (`trim_of` names the
  original; relation `trim` in the Library). Nothing is made again and no graphics card is used:
  `features/aria/server/mp3-cut.ts` copies the .mp3's own frames, so a cut lands within about 0.03 seconds and
  takes a millisecond. (The PC has no ffmpeg.) `trimRange()` decides what an awkward request means. Aria's page
  has no trim control yet.
- **A quick look at a figure needs no Blender (2026-11-29).** `look_at_figure` and
  `GET /api/eclipse/figures/<id>/look`: one picture with four views, drawn in the app from the .glb by
  `features/eclipse/server/quick-look.ts` (a small depth-buffer drawing routine; under a second for 700,000
  triangles) and kept as `data/eclipse/<id>-look.png` with `<id>-look.json` (triangles, size, texture). The model
  is told the numbers; only the person sees the picture. Blender's `render_preview` is still there for a lit render.
- **The soundboard (2026-11-29).** `/aria/soundboard` (`features/aria/components/Soundboard.tsx`,
  `features/aria/server/soundboard.ts`, table `AriaBoardButton`, `/api/aria/board`): buttons that each play one
  of your Aria sounds; several can play at once; keys 1 to 0 press the first ten. Deleting a sound removes its buttons.
- **The line for the graphics card can be seen and cleared (2026-11-29).** `gpuQueue.listJobs()` and
  `gpuQueue.clear()` in `core/queue/queue.ts`: clearing takes out everything waiting and stops every ComfyUI job
  being made (chat replies are left alone), on every ComfyUI, whether or not the line knows of a job there: a
  rebuild or restart of the app forgets the line, but ComfyUI carries on with what it had. `cancelJob(id)` stops
  one job; `comfyLines()` asks each ComfyUI what it is doing. Reached by `DELETE /api/queue` (with `?id=` for
  one job), the "Clear the line" button on the "in queue" notice, and four Flicker tools in
  `features/umbra/server/tools.ts` (given with the make_image, creator and eclipse tool ids): `queue_status`,
  `cancel_job`, `clear_queue` and `restart_comfyui`. The last closes and starts this PC's main ComfyUI
  (`apps/suite/core/queue/gpu/restart.ts`; its folder is `COMFY_DIR` in `.env`, or the usual one). A ComfyUI
  started that way has no window: what it prints goes to `lumen-start.log` in its folder. When the app gives up waiting on a ComfyUI job it now
  also stops that job in ComfyUI (`cancel()` in `core/queue/gpu/comfy-client.ts`); before, ComfyUI kept working on
  it and everything sent afterwards sat behind it.
- **How long a figure takes is set by its "shape detail" (2026-11-29).** `shapeDetail` in
  `apps/suite/features/eclipse/config.ts` (the recipe's box 94, `target_resolution`): Quick 1024, Standard 1280,
  Best 1536. It was 1536 for every quality, and a big rounded shape then took over half an hour (75 seconds a step
  in the two slowest steps); at 1024 the same picture took 6.5 minutes.
- **A ComfyUI the app starts must outlive the app (2026-11-29).** `suite rebuild` stops the app "and everything
  it started" (`taskkill /T` in `tools/suite/common.ps1`). A ComfyUI started by `restart_comfyui` was closed by the
  next rebuild a minute later, and Prism then listed every model the other PC lacks as "not downloaded yet".
  `startComfy()` in `apps/suite/core/queue/gpu/restart.ts` now starts ComfyUI through a go-between program that
  ends at once, so Windows no longer counts ComfyUI as something the app started (`detached` alone does not do
  this; both were tried). Prism's model lists now say "ComfyUI on Raider isn't answering" when a machine is off
  (`offline` in `listModels()` and `videoModelStatus()`, `notReadyReason` in `features/prism/components/types.ts`).
  If models show as not downloaded, first check that ComfyUI is running on port 8188.
- **Prism's second ComfyUI (port 8189, for Precision) is restarted when it has lost the graphics card (2026-11-29).**
  It was found running but answering every question with an error; `startSeparateComfy()` in
  `features/prism/server/comfy.ts` now closes it and starts it again.
- **The Library is in the launcher (2026-11-29).** Its id is `library` in `core/shell/apps.ts`; it keeps Lumen's
  colours (`core/shell/theme.ts`). Its three pictures were made with `tools/brand/make-library-brand.cjs`.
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
- **Eos, the drawing board (2026-11-29, Project Twilight step B6, all 4 of its steps).** A **plan** is data,
  never code: `apps/suite/features/eos/config.ts` has its shape and `cleanPlan()`, the one gate everything passes
  before it is stored (table `EosPlan`, `features/eos/server/plans.ts`, `/api/eos/plans`). The page
  (`features/eos/components/Eos.tsx`) saves by itself 0.7 seconds after a change; there is no Save button. A plan
  is an asset of type `plan` (Library tab "Plans"; opens at `/eos?asset=<id>`).
  - Flicker tools (step 4), in `features/eos/server/capabilities.ts`, given with the creator tool id: `start_plan`,
    `read_plan`, `change_plan` and `plan_brief`; `list_creations` kind "plans" finds the ids. `change_plan` takes a
    LIST of small changes (`add_page`, `add_region`, `add_part`, `change_part`, `move_part`, `remove_…`), carried
    out by `applyChanges()` in `features/eos/changes.ts`: all are done or none, a page or region can be named by
    id or by name (so a new page can be used later in the same list), and the result still passes `cleanPlan()`.
    Two pages may not share a name (a model asked for "a Recipes page" tends to rename Page 1 to it AND add it).
    A part type is understood by its id or its palette name ("Text input"). There is no heading part: the tool
    says so, because a model otherwise uses a text INPUT as a title.
    A removal by a Flicker shows no approval card. To add a kind of change, add a `case` in `applyChanges()`, its
    name to `CHANGE_KINDS`, and a few words to `change_plan`'s description.
  - The build brief (step 4): `buildBrief()` in `features/eos/brief.ts` writes the plan out as Markdown for a
    coder: each page and what it holds, what leads where, what the app takes in, what the plan does NOT decide,
    and a "done when" list. No model writes it, so nothing in it is made up. The "Build brief" button shows it in
    the side panel (Copy, Download); `GET /api/eos/plans/<id>/brief` gives it as a file; Flickers: `plan_brief`.
    Eos builds nothing itself: the brief is handed to whoever builds (the real build happens outside artifacts).
  - The page notices a change made elsewhere: every 4 seconds (and on coming back to the window) it asks for the
    list of plans, and if the open plan's `updatedAt` is newer than the page knows (`stamp`), fetches and shows
    it. Needed because the page saves the WHOLE plan, so an unnoticed Flicker change would be undone by the
    person's next one. It does nothing while a finger is down, or while the person's own change is unsaved or
    being saved. Two hands changing the same plan in the same second can still lose one change.
  - The shape: a plan has `pages` and `shared`. A page has its own regions on a 12-column grid; a region holds a
    stack of typed parts. A **shared** region ("On every page" in its properties) is kept ONCE, in the plan's
    `shared` list, and every page shows the shared regions and then its own (`pageRegions()`). So changing a
    shared region on one page changes it on all, with nothing to keep in step. A region's `shared` flag says
    which list it belongs in; the page changes both kinds as one list and `changeRegions()` sorts them back.
  - `layoutPlan()` puts a whole plan in order after any change: the shared regions are settled among themselves
    (they are the frame, the same on every page), then each page's own regions are fitted around them
    (`settle()` with the shared ones as `fixed`). A page shows at most 12 regions, shared and own together.
  - A plan saved before step 2 has no `shared` list and comes out of `cleanPlan()` with an empty one.
  - Links (step 3): a button or menu item has `leadsTo`, the ID of the page it opens (never the page's name, so
    renaming a page breaks nothing); "Leads to" in its properties. `linksInOrder()` runs inside `layoutPlan()`,
    so after every change no part leads to a page that is gone: a link to a deleted page becomes "nowhere"
    (never a link to some other page). Which part types can lead somewhere is the `leadsTo` field in `PART_TYPES`.
  - The clickable preview (step 3): `previewCode()` in `apps/suite/features/eos/preview.ts` writes the whole plan
    out as the source of ONE React component (the plan as data at its top, then a fixed component that draws it).
    It imports only `react`, so it runs from this PC. The Preview button shows it in the artifact side panel
    (`DocumentPanel` from `core/chat/documents.tsx`, in AppShell's `overlays`), with its Code view, Copy and
    Download. Code is only ever written FROM the plan. An open preview is written again after each save, not on
    each keystroke. It is not stored in the Artifacts list (that table belongs to chats and Flickers).
    To change how a part looks in the preview, change `COMPONENT` in `preview.ts`; the sketch on the board is
    `PartView.tsx`.
  - Regions are moved and resized by our own grid, `features/eos/components/RegionGrid.tsx`, with the browser's
    pointer events. The library `react-grid-layout` was tried first and removed the same day: on the iPad it felt
    jumpy, because on every finger movement it rearranged the other regions and redrew through React.
  - The rule for anything dragged in Eos: **while a finger is down, React draws nothing.** The held thing is moved
    by setting its style by hand, at most once per screen refresh (`requestAnimationFrame`); the plan changes
    once, when the finger lifts. `RegionGrid.tsx` places every region by hand after each draw for the same
    reason (React's `style` and a drag must not both set the place). Parts follow the same rule (`startDrag()`
    and `landing()` in `Eos.tsx`): only the landing line goes through React, a handful of times per drag.
  - Other regions stay still during a drag and make room once it ends: `settle()` in `config.ts`. The dashed
    box shown while a region is held is where it will really end up (`landingOf()`, the same sum). The region just
    dropped, resized or added to keeps its place; one in its way slides sideways along its row if there is room
    (so dropping the sidebar on the right swaps it with the main area), else goes underneath; then gaps close
    upward. `cleanPlan()` runs it too, so a stored plan never has overlapping regions.
  - A region moves only by the grip in its title and resizes only by its corner (44 pixels, always showing);
    both have `touch-action: none`. A finger anywhere else on a region scrolls the page.
  - A header lays its parts side by side; other regions stack them.
  - Each part type is drawn at a fixed height (`PART_TYPES` in `config.ts`), so `rowsNeeded()` can say how tall a
    region must be. The title, padding and gap sizes are in both `config.ts` and `eos.css`: change both.
  - Inside a region use a `<div>`, not a `<header>`: `core/shell/styles/base.css` styles EVERY `<header>` as the
    app's top bar.
  - Touch is checked here with simulated touch events only; how it FEELS can only be judged on the iPad.
  - Its three brand pictures are made from its mark (a sun rising behind a teal and a violet panel) by
    `tools/brand/make-eos-brand.cjs` (run from `apps/suite`, with the mark's .png). The mark was replaced
    2026-11-29 with a cleaner one whose background is already see-through; the script only trims it and refuses
    a picture with no see-through background. A short name
    leaves the mark narrower than the 1600 pixel header picture, so the script puts it against the RIGHT (the
    header shows the picture in the top right corner; at the left it sat too far from the corner). After
    changing any app's header mark, raise `BRAND_VERSION` in `apps/suite/core/shell/AppBanner.tsx`, or browsers
    keep showing the old one.
- **What a real Flicker taught us about tools (2026-11-29, trying Eos's four with a small local model).**
  - A tool that only looks says so: `readOnly: true` on its `Capability` (`core/creators/contract.ts`; `read_plan`,
    `plan_brief`, `list_creations`). The agent (`features/umbra/server/agent.ts`) still runs it, and if the answer
    is word for word what it gave last time it says "nothing has changed"; after two such rounds with nothing
    done in between, the next round is the answer (`MAX_SAME_LOOK_ROUNDS`, `sameLookReply()`). Before this a
    small model re-read a plan nine times. Give `readOnly` to any new tool that only reads.
  - A reply's work log (`workLogFromSteps()` in `features/umbra/server/bots.ts`, read by the model on the next
    message) now carries each step's suite link, e.g. `(/eos?asset=<id>)`. Without it the Flicker knew it had
    "started a plan" but not which, looked the plans up by name, and changed the wrong one of two with one name.
    So: a tool that makes or works on a thing should give a link to it in its result's `links`.
  - The root of the looping: **tool descriptions fill a small model's window.** A Flicker with the creator,
    make_image and eclipse tool ids has 40 tools whose descriptions are about 34,500 characters, of a window of
    about 58,000 (16,384 tokens) with 4,096 tokens kept for the answer. Tool answers are then cut to fit, and a
    model shown part of an answer asks again. The log line `[umbra-agent] window tight` (in `suite-prod.log`)
    says when and by how much. Fixed later the same day: see "A local Flicker is shown only the tools a
    message needs". Keep new tool descriptions short all the same.
  - A scriptable browser for checks the Browser pane cannot do: `playwright-core` is in the npx cache and its
    browsers in `%LOCALAPPDATA%\ms-playwright`; a script sets the cookie `assistant-user` to a profile id.
- **Claude's Browser pane cannot run React artifacts (2026-11-29).** In its sandboxed frames the scripts from
  `/api/artifact-runtime/` do not load ("Babel is not defined"), though the server sends them. To check an
  artifact there, run its code in a frame without `sandbox`. Not yet checked in a normal browser on the dev app.
- **A hidden test browser does not run animations (2026-11-29).** A page opened while the pane is hidden may not
  draw at all (Next.js waits for a screen refresh that never comes; seen with `/eos`). A size read from the page while Claude's Browser
  pane is hidden can be the size from BEFORE a CSS transition. Read the element's `style`, or what was saved.
- **A new app needs three pictures** in `apps/suite/public/brand/` named after its id: the banner (`<id>.png`,
  2560×300), the icon (`icons/<id>.png`, 192×192, see-through) and the header mark (`cutouts/<id>.png`, about
  1600×700, see-through, symbol and name). Then an entry in `apps/suite/core/shell/apps.ts`, its colours in
  `apps/suite/core/shell/styles/theme.css`, its stylesheet in `apps/suite/app/globals.css`, and its id in the `APPS`
  list of `apps/suite/eslint.config.mjs` (the no-importing-another-app rule).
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
