# Lumen

Gabriel DeBoer's suite of AI apps for making things, running on his own PC. It was called Illumination
Intelligence until November 2026; the folder and GitHub repo keep that name.

All of it is one Next.js app, `apps/suite`, with one route per app. A nine-dot launcher switches between them.

`CLAUDE.md` is the project's working notes: where things are, how it runs, and the decisions behind it.

## The apps

- **Umbra** (`/umbra`): chat and Flickers. A Flicker is a chat bot with a look, a personality, a purpose, a model
  and tools. Each can hold several conversations, run tasks on a schedule, and hand a job to another Flicker.
  Each profile picks one **primary Flicker**: its chat is the suite's main chat. The **Coder** side has Flickers
  that work on the real PC and ask before anything risky. The **Code tutor** (`/umbra/tutor`) reads a project's
  code and explains it, and never changes anything.
- **Prism** (`/prism`): image studio. Pictures with ComfyUI (FLUX.2 Klein), art styles, enlarging (up to 8K),
  background removal, short videos with Wan 2.2, and training your own styles. Setup notes:
  [docs/prism-upscale.md](docs/prism-upscale.md), [docs/prism-video.md](docs/prism-video.md),
  [docs/prism-models.md](docs/prism-models.md).
- **Eclipse** (`/eclipse`): turns one picture into a textured 3D figure (.glb) with ComfyUI and TRELLIS.2, with
  edits and exports through Blender. Setup: [docs/eclipse.md](docs/eclipse.md).
- **Astra** (`/astra`): font maker. Draw or trace letters and export a font.
- **Halo** (`/halo`): makes Lottie animations from templates. Flickers' looks come from here.
- **Aegis** (`/aegis`): scans a repo for over-engineering and messy organization, and writes suggestions.

## Models

A Flicker can think with:

| Kind | Where it runs | Cost |
| --- | --- | --- |
| The "fish" (Gemma, Qwen and others through Ollama) | This PC's graphics card | Free |
| Auto | Picks a local fish for each message; may pick Cloud Fish for hard ones | Mostly free |
| Cloud Fish, Kimi Fish | Ollama's servers | From the Ollama plan's monthly allowance |
| Claude Sonnet, Claude Haiku | Anthropic's servers | From the Claude plan's monthly API credit |

A Flicker on an online model shows an **Online** tag. `/umbra/spending` shows what the online models have cost
this month and each one's monthly limit; past its limit, a pot's requests are refused until the 1st.

Ollama and ComfyUI share one graphics card. Jobs wait their turn in `apps/suite/core/queue/queue.ts`.

## What a chat can do

- **Artifacts:** documents, web pages, SVG images, diagrams, interactive React components and code files that a
  reply makes are saved and can be opened beside the chat. The list is at `/umbra/artifacts`.
- **Photos:** the add-photo button shows when the Flicker's model can see images (`VISION_MODELS` in
  `apps/suite/core/models/catalog.ts`).
- **Memory:** the newest messages are read word for word, older ones are folded into a running summary, and every
  exchange is saved so it can be recalled later from any of that Flicker's conversations. Facts about you are
  shared by Flickers with Memory switched on. `/umbra/memory` shows all of it, to edit or forget.

## Run

Needs Node 22.5 or newer (the database uses the built-in `node:sqlite`) and Ollama running. Prism and Eclipse
need ComfyUI. Web search needs Docker Desktop (`npm run search`).

First time only:

```bash
npm run install:suite
```

| | Command | Port | Use it for |
| --- | --- | --- | --- |
| The live app | `.\suite.cmd start` | 3000 | Everyday use, on this PC and on the phone |
| Development | `npm run dev` | 3001 | Working on the code. Page changes show up straight away |

The live app is run only through `suite.cmd` in the top folder:

| Command | What it does |
| --- | --- |
| `.\suite.cmd status` | Says what is running |
| `.\suite.cmd start` / `stop` / `restart` | The live app |
| `.\suite.cmd rebuild` | After code changes: builds the new version beside the running one, then switches. A failed build changes nothing |
| `.\suite.cmd rollback` | Goes back to the build before the last one |
| `.\suite.cmd setup` | One-time: makes the supervisor start at sign-in |

A supervisor restarts the live app if it stops. Don't use `npm run prod`, `start-prod.cmd` or
`rebuild-prod.cmd` for the live app: they build over the running app.

Check the code with `npx tsc --noEmit` in `apps/suite`.

### Settings

In `apps/suite/.env` (never in git). All optional unless the feature is wanted.

| Setting | What it is for |
| --- | --- |
| `ANTHROPIC_API_KEY` | Claude for Flickers |
| `OLLAMA_API_KEY` | Cloud Fish |
| `OLLAMA_CHAT_NUM_CTX` (default `8192`) | Context window for plain conversation. Smaller uses less graphics memory |
| `OLLAMA_NUM_CTX` (default `16384`) | Context window for Flickers that read web pages, files or command output, and for Aegis |
| `MEMORY_EMBED_GPU` (default off) | `1` puts the embedding model on the graphics card |
| `OLLAMA_KEEP_ALIVE_APP` (default `10m`) | How long a chat model stays on the card after its last message |
| `CODER_PRIMARY_URL`, `CODER_ASSIST_URL`, `CODER_API_KEY` | The Coder side's two models on the Alienware |

Two settings on Ollama itself roughly halve what the context window costs. Set them once in PowerShell, then
quit Ollama from the tray and start it again:

```powershell
setx OLLAMA_FLASH_ATTENTION 1
setx OLLAMA_KV_CACHE_TYPE q8_0
```

## Phone access (Tailscale)

The live app is shared privately through Tailscale at **https://illumination.shrimp-bitterling.ts.net**. Only
devices signed in to the same Tailscale account can open it. Tailscale Serve forwards that address to port 3000
and stays on across restarts; the app itself has to be running.

To stop sharing: `tailscale serve --https=443 off`. ComfyUI and Ollama are never shared; only the suite's pages are.

## Layout

```
suite.cmd                 start, stop, rebuild the live app (tools/suite/)
apps/suite/               the Next.js app
  app/                    routes only
    (apps)/<app>/         pages; each shows a component from features/
    api/<app>/            the server addresses the pages call
    globals.css           the list of stylesheets, in order
  features/               one folder per app
    umbra/  prism/  eclipse/  astra/  halo/  aegis/
      components/         what it draws
      server/             its server code
      config/ or config.ts
      <app>.css
  core/                   what every app plugs into
    models/               talking to models: Ollama, Claude, Cloud Fish, limits, the model lists
    queue/                the line for the graphics card
    db/                   the database and profiles
    shell/                header, launcher, side panel, themes, shared styles
    chat/                 messages, photos, documents, memory, artifacts
    creators/             the capability contract a page and a Flicker both call
  public/brand/           banners and icons
  data/                   SQLite databases and what the apps make (not in git)
  scripts/                one-off helpers (icons, flame art, trying Prism from the command line)
docs/                     setup notes for Prism and Eclipse
tools/                    the suite command, Blender scripts
```

The rule for new code: a feature imports from `core/` and from itself, not from another feature.

## Adding an app

1. Add an entry to `apps/suite/core/shell/apps.ts`.
2. Make `apps/suite/features/<id>/` with `components/`, and `server/` if it needs one.
3. Make the page `apps/suite/app/(apps)/<id>/page.tsx` that shows the feature's main component, and any
   addresses it calls under `apps/suite/app/api/<id>/`.
4. Put its banner at `apps/suite/public/brand/<id>.png` and its icon at `apps/suite/public/brand/icons/<id>.png`.
5. Give it colors in `apps/suite/core/shell/styles/theme.css` under `[data-theme="<id>"]`, and list its
   stylesheet in `apps/suite/app/globals.css`.

To remake generated art: `node scripts/make-icons.mjs` (home-screen icons) and `scripts/make-flame-sprites.py`
(Umbra's flames; run it with ComfyUI's Python, see the file).

## Data and secrets

SQLite files live in `apps/suite/data/` and are gitignored, as are `.env` files. Model weights stay in Ollama's
and ComfyUI's own folders.

## License

MIT. See [LICENSE](LICENSE).
