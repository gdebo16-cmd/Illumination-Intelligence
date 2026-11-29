# Lumen

> Renamed from Illumination Intelligence in Project Twilight (November 2026). The old Lumen chat app is gone:
> chat now lives with your primary Flicker in Umbra, and teams were removed. Parts of this README below still
> describe the older layout; `CLAUDE.md` is current.

Gabriel DeBoer's suite of local AI apps: Lumen, Prism, Umbra, Astra, Eclipse, and Halo. They all live in one Next.js app, `apps/suite`, with one route per product. A nine-dot launcher in the top-right of every app switches between them.

Working apps:

- **Lumen**: local chat through Ollama. With a model that can see images, an add-photo button appears in the message box.
- **Prism**: image studio. Makes pictures with ComfyUI (FLUX.2 Klein 4B), with art styles and shapes, and can enlarge them (Fast 4×, Photo 4×, or Enhance to 4K / 8K). ComfyUI must be running (`run_nvidia_gpu.bat`). Which model files go where is in [docs/prism-upscale.md](docs/prism-upscale.md). It also makes short videos, from a picture or from words, with Wan 2.2 (Fast 5B or Better 14B); setup is in [docs/prism-video.md](docs/prism-video.md).
- **Eclipse**: 3D figure maker. Turns one picture (a Prism picture or a file) into a textured 3D figure (.glb) with ComfyUI and TRELLIS.2, to spin on screen, view in AR on an iPhone, or download. Which model files go where is in [docs/eclipse.md](docs/eclipse.md).
- **Umbra**: agent bots called Flickers. Create one with a look, a personality, a purpose, a model and tools, then chat with it; Flickers can also run scheduled tasks and hand a job to another Flicker. The **Code tutor** (`/umbra/tutor`) explains a project's code: it reads files and recent changes, and never changes anything.
- **Aegis**: repo scanner. Enter a folder on this PC (`C:\code\my-app`), a git link, or `owner/repo`, and press **Scan**. It lists over-engineering, redundant layers and messy organization (duplicate files, unused folders, stylesheets that override themselves, pasted code, import loops, stale doc paths, unused exports …), most important first, with the evidence and a fix for each. **Suggestions** lists code that does the same job in several files and could live in one (pages that build the same frame, the same steps with different names): the scan finds them and a local model (you pick which, through Ollama) reads the code and writes each one up, with what's shared, how each copy differs, a plan and a sketch. Without Ollama you get the scan's plainer version. Then come **Learning opportunities** (the idea behind each kind of problem) and an **AI Prompt** with a Copy button to hand to a coding agent; written suggestions are added to it as they finish. Folders are read in place and never changed; a link is copied into `data/aegis/clones/` for the scan, then deleted (needs git). The scan itself runs on the code's structure, not AI, and takes about a second; only the suggestion write-ups use a model. Code: `features/aegis/server/` (`scan.ts` runs the checks in `checks.ts` and `imports.ts`; `suggest.ts` finds suggestions and `advise.ts` has a model write them; `report.ts` writes the lessons and the prompt).

Artifacts (Lumen and Umbra): documents (Markdown), web pages (HTML), images (SVG), diagrams (Mermaid), interactive React components and code files a reply makes are saved as artifacts. Models write them as `<document title="…">` or `<artifact type="html|svg|mermaid|react|code" title="…">` blocks (a whole document, page, SVG or ```mermaid diagram in a fenced code block counts too). Web pages, diagrams and components run in a sandboxed frame that can't reach the app; their libraries (Mermaid, Babel, Tailwind, and React 18 from `vendor/artifact-runtime`) are served by the app itself, so they work without internet. `.md`, `.html`, `.svg` and `.mmd` files a Flicker writes in Refract are saved too. Lumen lists them in the sidebar under **Artifacts**. Umbra lists them at `/umbra/artifacts` (the **Artifacts** button on the Flickers page), and each Flicker or team chat has its own Artifacts button. Writing a document again with the same title in the same chat updates it. Artifacts stay when you clear or delete a chat; delete one from its list. Code: `core/chat/artifacts.ts`, `core/chat/documents.tsx`, `app/api/artifacts/`.

Photos in chat (Lumen and a Flicker's chat in Umbra): the add-photo button only shows for models listed in `VISION_MODELS` in `apps/suite/config/models.ts`. Add a model's id there when you install one that can see images.

Memory (Lumen and each Flicker's chats): the model only reads a small window, so the graphics card holds less, and three things keep the thread. The newest messages go in word for word. Older ones are folded into a running summary of the chat, a batch at a time, by the chat's own model after it replies. And every exchange is saved with an embedding, so when the talk comes back to something old, the matching exchanges are looked up and shown to the model with their dates (Lumen looks through all of a profile's chats; a Flicker or a team through its own). Names, numbers and codes in your message ("Mara", "$900", "qwen3.5") are also looked for word for word, so they're found even when meaning search misses them. After each reply, the chat's model also picks out lasting facts about you. Facts about you are shared: what you tell Lumen, a Flicker knows, and the other way round. Things only about one Flicker's work with you ("call me captain") stay its own notes. The core facts always go in, and the rest when they match what's being talked about. Flickers do this when their **Memory** tool is on; they also use what they know in tasks, jobs handed to them and teams. A Flicker's settings page lists its own notes and the shared facts, and **Forget** removes one (a shared one everywhere). Deleting a Flicker deletes its own notes; shared facts stay. A scheduled task reads its last three reports, so it says what's new instead of starting over; a job handed to a Flicker brings up what that Flicker remembers about it. Deleting or clearing a chat removes its summary and saved exchanges.

The **Memory** page (`/umbra/memory`; also in Lumen's side panel and Umbra's) shows everything remembered: facts about you, each Flicker's own notes, and for each chat its summary and exactly what was recalled for its latest message. Facts can be edited, added or forgotten there, and a chat's summary started over. Code: `core/chat/chat-memory.ts` (summary and recall), `core/chat/memory.ts` (facts, Flicker notes and embeddings). It needs the embedding model once: `ollama pull nomic-embed-text`.

Graphics memory: settings for `apps/suite/.env`, all optional.

| Setting | Default | What it does |
| --- | --- | --- |
| `OLLAMA_CHAT_NUM_CTX` | `8192` | Context window for conversation (Lumen, and Flickers without web, code or Refract tools). Smaller uses less graphics memory; the summary and recall cover what no longer fits. |
| `OLLAMA_NUM_CTX` | `16384` | Context window for Flickers that read web pages, files or command output, and for Aegis. |
| `MEMORY_EMBED_GPU` | off | The embedding model runs on the processor. Set to `1` to put it on the card. |
| `OLLAMA_KEEP_ALIVE_APP` | `10m` | How long a chat model stays on the card after its last message. |

Two settings on Ollama itself roughly halve what the context window costs, with no visible change in answers. Set them once in PowerShell, then quit Ollama from the tray and start it again:

```powershell
setx OLLAMA_FLASH_ATTENTION 1
setx OLLAMA_KV_CACHE_TYPE q8_0
```

Eclipse is a "coming soon" page until it's built.

Lumen, Prism and Umbra share one graphics card; `core/queue/queue.ts` unloads one engine's model before the other runs.

To remake generated art: `node scripts/make-icons.mjs` (home-screen icons) and `scripts/make-flame-sprites.py` (Umbra's flames; run it with ComfyUI's Python, see the file).

## Run

Needs Node 22.5 or newer (the database uses the built-in `node:sqlite`). Chat needs Ollama running on this machine.

First time only:

```bash
npm run install:suite
```

There are two ways to run it, on different ports so both can run at once:

| Mode | Command | Port | Use it for |
| --- | --- | --- | --- |
| Production | `npm run prod` | 3000 | Everyday use, on this PC and on your phone. Fast and stable. |
| Development | `npm run dev` | 3001 | Working on the code. Changes show up instantly. |

`npm run prod` builds the app, then starts it. After changing code, stop it (Ctrl+C) and run it again so the phone gets the new version. `npm run start` restarts the last build without rebuilding.

Open `http://localhost:3000` (production) or `http://localhost:3001` (development). You'll pick a profile, then land on Lumen.

## Phone access (Tailscale)

The production app is shared privately through Tailscale at **https://illumination.shrimp-bitterling.ts.net**. Only devices signed in to the same Tailscale account can open it. Tailscale Serve forwards that address to port 3000 and stays on across restarts; the app itself has to be running (`npm run prod`).

To stop sharing: `tailscale serve --https=443 off`. ComfyUI and Ollama are never shared; only the suite's pages are.

## Layout

```
apps/suite/                    the Next.js app
  app/
    layout.tsx                 root layout (html, globals.css)
    page.tsx                   redirects to /lumen
    select-user/               profile picker
    (apps)/                    every product; layout.tsx requires a profile
      lumen/                   page.tsx, layout.tsx (chat state), _components/
      prism/ umbra/ astra/ aegis/ refract/ eclipse/ halo/
    api/
      lumen/                   chat, conversations
      artifacts/               the Markdown documents Lumen and Umbra wrote (list, open, delete)
      users/select/            set or clear the profile cookie
  components/                  shared across apps: AppLauncher, ComingSoon, MessageContent, CodeBlock, documents
  config/
    apps.ts                    the list of apps the launcher shows
    models.ts                  Ollama models per page type
  core/shell/hooks/                       shared React core/shell/hooks
  lib/                         server code: db, users, memory, chat-memory, prompts, GPU queue
  public/brand/                the locked Artemis banners
  data/                        SQLite databases (not in git)
services/                      backends that aren't part of the Next app
  prism/workflows/             ComfyUI workflows for Prism
```

## Adding an app

1. Add an entry to `apps/suite/config/apps.ts`.
2. Create `apps/suite/app/(apps)/<id>/page.tsx`. Start with `<ComingSoon appId="<id>" />`.
3. Put its banner in `apps/suite/public/brand/<id>.png`.

App-only components go in that app's `_components/` folder; anything two apps use goes in `apps/suite/components/`. API routes go under `app/api/<id>/`.

Heavy backends (image generation for Prism, for example) go in `services/<name>/` as their own process. The Next app calls them over HTTP.

## Data and secrets

SQLite files live in `apps/suite/data/` and are gitignored. `.env` files are gitignored. Model weights stay in Ollama's and ComfyUI's own folders.

## License

MIT. See [LICENSE](LICENSE).
