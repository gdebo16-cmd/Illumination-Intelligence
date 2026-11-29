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
| Halo | `/halo` | Makes Lottie animations from templates | `apps/suite/features/halo/` |
| Eclipse | `/eclipse` | Turns a picture into a 3D figure (.glb) with ComfyUI (TRELLIS.2) | `apps/suite/features/eclipse/` |

The launcher's list of apps is `apps/suite/core/shell/apps.ts`.

## Where things are

Every path in this file is written from the top of the repo. Since Project Twilight step A5 (2026-11-28) each
app lives in one folder under `features/`, and what they share is in `core/`. The old `lib/`, `components/`,
`config/` and `hooks/` folders are gone.

- `apps/suite/features/<app>/`: one app.
  - `components/`: what it draws on screen.
  - `server/`: its server code (and files that code reads, such as Prism's ComfyUI recipes).
  - `config.ts` or `config/`: its settings, readable by both the browser and the server.
  - `<app>.css`: its styles.
- `apps/suite/core/`: what every app plugs into.
  - `core/models/`: the one place the app talks to models. `ollama.ts` (local; never call Ollama's address from anywhere else), `claude.ts`, `cloud-model.ts` (Cloud Fish), `cloud-budget.ts` (monthly limits), `catalog.ts` (the model lists), `auto-model.ts`.
  - `core/queue/`: the line for the graphics card (`queue.ts`) and the GPU workers.
  - `core/db/`: `db.ts` makes the SQLite tables (new columns are added with `addColumn`); `user.ts` says who is asking.
  - `core/shell/`: header, launcher, side panel, themes, shared styles and hooks.
  - `core/chat/`: showing messages, photos and documents; chat memory; facts; artifacts.
  - `core/creators/`: the capability contract that a page and a Flicker both call.
- `apps/suite/app/`: routes only. `app/(apps)/<app>/page.tsx` is a page that shows a component from `features/`;
  `app/api/<app>/` is the server addresses the pages call. `app/globals.css` lists the stylesheets, in order.
- `apps/suite/data/`: the SQLite databases. Not in git.

The rule: **a feature imports from `core/` and from itself, not from another feature.** It is not fully true yet.
Umbra's tools reach into Prism, Halo and Eclipse, Eclipse reaches into Prism, and `core/creators` reaches into
features. Phase B's plugin contract is what removes those; don't add new ones.

### Umbra in more detail (`apps/suite/features/umbra/server/`)

- `apps/suite/features/umbra/server/bots.ts`: Flickers and their chats. A bot of kind `'tutor'` is a Code tutor project, not a Flicker.
- `apps/suite/features/umbra/server/tools.ts`: every tool a bot can use, by tool id (`apps/suite/features/umbra/config/umbra.ts` lists the ids).
- `apps/suite/features/umbra/server/agent.ts`: the loop that lets a model call tools, round after round, until it answers.
- `apps/suite/features/umbra/server/runs.ts`: runs a chat reply in the background, so it keeps going if the page closes.
- `apps/suite/features/umbra/server/tutor.ts`: the Code tutor: read-only tools, the learning log, and its instructions.
- `apps/suite/features/umbra/server/code.ts`: the reading tools (and the parked Code helper's edit tool), kept inside one folder.
- `apps/suite/features/umbra/server/tasks.ts` and `scheduler.ts`: scheduled tasks.
- `apps/suite/features/umbra/server/threads.ts`: a Flicker's threads, separate conversations besides its main chat. A message's `thread_id` (empty for the main chat), the chat key `umbra:<bot id>:<thread id>` and a run's thread all come from here. The API has them (`/api/umbra/bots/<id>/threads`, and `?thread=` on the messages and chat addresses). A Flicker's chat page lists them in its side panel and opens one at `/umbra/<bot id>?thread=<thread id>` (`BotChat.tsx`, `BotChatWithThread.tsx`).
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
  A supervisor (started at sign-in, also in `suite.ps1`) restarts the app if it stops. It never builds.
  Do not use `npm run prod`, `start-prod.cmd` or `rebuild-prod.cmd` for the live app: they build over
  the running app and fight the supervisor.
- Needs Ollama running. Prism needs ComfyUI. Web search needs Docker Desktop (`npm run search`).
- Check the code with `npx tsc --noEmit` in `apps/suite`.

## Rules

- Never read or write `.env` files or keys. Never commit without being asked.
- Plain, friendly wording in the app; no jargon in what users see.
