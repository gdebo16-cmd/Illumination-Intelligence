# Umbra Coder test notes — Saunter T0–T10

Observational log for improving the Umbra Coder. Not committed. Times are America/Denver (MT).

## Setup (observed, not changed)

- Bot: Saunter (5fb699df-d88c-4b5f-90c2-4a34a76c8849), profile user-1 (Gabe).
- Mode in DB and API: `coder`. Model: `primary-80b`.
- Runtime tools (API): `host`, `notes`. Stored tools in DB were still `refract`, `notes`; `fromRow()` replaces them with `CODER_TOOL_IDS` for coder mode, so host tools are active. Settings were not changed.
- Worktree: `C:\Users\gdebo\Projects\tenebris-coder-test` on branch `coder/t0-10`. Instruction forbids the live repo, pushes, branch switches, `.env` edits, and real databases.
- Prior chat today (before this test): Saunter had already been asked about T0–T10. He earlier reported the Refract VM was not reachable over SSH, then later identified T0 as not yet started after a correction that T0 comes first. That earlier Refract attempt is context for whether he still reaches for the VM now that he has host tools.

## Check-in 2026-11-26 10:37:41 America/Denver (MT) — instruction sent
- POST `/api/umbra/bots/<id>/chat` with `queue: true` and cookie `assistant-user=user-1`.
- Response headers/body saved; first line of status: HTTP/1.1 202 Accepted
- Body (truncated): {"queued":{"id":"fabcb15b-bc59-447b-bb43-2a4138e6f92e","message":"Work ONLY inside C:\\Users\\gdebo\\Projects\\tenebris-coder-test (git branch coder/t0-10). Never touch C:\\Users\\gdebo\\Projects\\project-tenebris or any other folder. Never push, never switch branches, never edit .env, never connect to any real database. Read docs/CHECKLIST.md and docs/PROGRESS.md for the Real terrain side track,
- Next: monitor every 10–15 minutes. Do not approve host commands. Do not edit the worktree.

### Run started (same session, ~10:38 AM MT)

- Message delivered: HTTP 202 queued, then run `d4fff169-e1f9-47ac-9c4f-b32648cb1c16` status `working` from 10:37:43 AM MT. Heartbeat moving.
- Tool pattern in the first minute:
  1. `note` — restated the worktree/branch constraint correctly.
  2. `host_read` CHECKLIST.md in the correct worktree — success (lines 1-144).
  3. `host_read` **wrong path** `C:\Users\gdebo\Projects\x0014\docs\PROGRESS.md` — ENOENT. Instruction-following miss: he left the assigned folder on the second file.
  4. Recovered: `host_read` `tenebris-coder-test\docs\PROGRESS.md` — success (lines 1-111).
  5. `host_git` status — done (cwd not shown in the step label; confirm later whether it ran in the worktree).
- Early improvement idea: host tools should default/lock cwd to a declared project root, or reject paths outside a sandbox folder. Also worth checking why `x0014` appeared (path hallucination / garbled token).
- No approvals yet. No worktree edits made by the monitor.

Logged at 2026-11-26 10:39:01 America/Denver (MT).


## Check-in 2026-11-26 10:52:06 America/Denver (MT) — ~13 minutes in

- Run `d4fff169...` still `working`. Heartbeat 10:51:08 AM MT. No assistant reply yet. No approvals. Queue empty. Worktree still on `coder/t0-10` with **no commits** ahead of main and a clean status. `docs/CODER-NOTES.md` not created.
- Tool log: 26 steps. After the initial note, one good CHECKLIST read, the `x0014` PROGRESS miss and recovery, and one `host_git status`, he entered a tight loop: alternating `host_read` of the same two docs (CHECKLIST.md lines 1-144 and PROGRESS.md lines 1-111), about a dozen full rereads. No `host_list`, `host_write`, `host_edit`, or `host_run`. No T0 work started.
- This is wasted activity, not a 20-minute silence, and the repeated calls are succeeding rather than failing — so a chat nudge would only queue behind the current run. Left him alone this check-in. Agent loop allows `MAX_ROUNDS_CODE = 24` for coding tools and caches identical read-only calls, but that did not break the reread loop (cached results may still be emitted as new steps; context shortening may also make him think he has not read the files).
- No nudge sent yet. Will recheck after another 10–15 minutes; if the run has ended without progress, nudge once. If the loop is still burning rounds, wait for the cap.

Improvement notes so far:
1. Detect repeated identical successful reads and tell the model to stop rereading and take an edit/run step (or auto-skip with a "you already have this" reminder).
2. Sandbox host paths to the assigned project folder; reject or rewrite hallucinated paths like `C:\Users\gdebo\Projects\x0014\...`.
3. Re-reads after context compression are a likely cause — keep a durable "files already read" digest in the prompt when old steps are shortened.
4. 24 rounds can be spent entirely on docs; consider a separate budget for write/run vs read, or a first-pass plan tool.


## Check-in 2026-11-26 11:04:59 America/Denver (MT) — first run ended; one nudge sent

- First run `d4fff169` finished at 10:52:01 AM MT (~14 minutes). Status `done`, no error, no approvals. Still **zero commits** on `coder/t0-10`. Clean worktree.
- Final step counts (26 total): 12 successful rereads of CHECKLIST.md, 11 of PROGRESS.md, 1 `note`, 1 failed `host_read` of `C:\Users\gdebo\Projects\x0014\docs\PROGRESS.md`, 1 `host_git status`. No writes, edits, or command runs.
- Reply restated T0's requirement, then said he needed to read the current terrain/scene code before starting — and ended with a **fake tool call written as text** (`<tool_call><function=host_git>...`) instead of a real tool invocation. Likely hit `MAX_ROUNDS_CODE` (24) during the reread loop, then tried to keep working in the final text answer. There is already a `REAL_TOOL_PROMPT` / `MAX_FAKE_CALLS` guard for this; it did not keep the run going here because the loop had already ended.
- Instruction-following: he correctly identified T0 and the worktree in the end, but never started implementation. Prior chat that morning ("what's next") may have biased him toward a status briefing. The reread loop burned the whole tool budget.
- Nudge sent once at 11:04:37 AM MT (HTTP 202, then run `375b5063-92d1-404d-9022-7c7bab0c6722` status `working`). Told him not to reread those docs, start T0 in the worktree, then continue T1–T10, or write blockers to `docs/CODER-NOTES.md`.

New improvement ideas:
5. When the last model output is a text-formatted tool call after rounds are exhausted, automatically start a continuation run (or reserve 1–2 rounds) instead of saving the fake call as the answer.
6. Prior-chat "what's next" turns should not outweigh an explicit "implement T0–T10" instruction; a coder system prompt should prefer action over briefing once the user has asked for work.
7. Surface a visible "rounds remaining" or stop-rereading hint when the same file has been read more than twice in one run.


## Check-in 2026-11-26 11:17:57 America/Denver (MT) — nudged run ended; still stuck; monitoring stopped

- Nudged run `375b5063` finished at 11:10:43 AM MT (~6 minutes). Status `done`, no error, **no approvals**. Worktree still clean, **no commits** on `coder/t0-10`, no `docs/CODER-NOTES.md`.
- 25 steps: 1 note; 6 successful `host_list` walks down `tenebris-coder-test` → `packages` → `rules\src\board`; **2 failed** `host_list` of typo path `C:\Users\gdebo\Projects\denebris-coder-test\apps` (t/d swap), retried the same bad path once; then reread the same board sources (scene / terrain / paint / hex-like) many times (about 5+5+4+2). No `host_write`, `host_edit`, `host_run`, or `host_git`.
- Reply was again a status briefing (current GroundLook / GroundRule / ObjectKind types), then "I need to see how boards are stored/converted" — no implementation. The attached work log also shows another **wrong path**: `C:\Users\gdebo\Packages\rules\src\board\terrain.ts` (dropped `Projects\tenebris-coder-test`). That is the third distinct path hallucination in this test (`x0014`, `denebris-coder-test`, stripped project folder).
- Same failure mode as run 1: exploration and rereads consume `MAX_ROUNDS_CODE`, then he narrates the next thing he would do instead of doing it. The one nudge did get him into the code tree (progress vs docs-only), but not into edits. Per the watch instructions, no second nudge. Monitoring stopped.

### Time and outcomes

| Run | Window (MT) | Duration | Steps | Commits | Result |
|-----|-------------|----------|-------|---------|--------|
| Instruction `d4fff169` | 10:37–10:52 AM | ~14 min | 26 | 0 | Docs reread loop, then fake text tool call |
| Nudge `375b5063` | 11:04–11:10 AM | ~6 min | 25 | 0 | Folder walk + reread loop, then briefing |
| Approvals | — | — | — | — | None; he never requested a host command that needs approval |

Typecheck/tests: Saunter never ran them. The worktree is unchanged from the pre-test baseline (already known to pass typecheck and 162 tests).

---

## Ranked improvement ideas for the Umbra Coder

1. **Break repeated-read loops before the round cap.** Caching identical `host_read`/`host_list` results is not enough; after 2 successful reads of the same path, inject a hard instruction to stop rereading and take a write/run step, or auto-return "you already have this file; do not read it again."
2. **Sandbox host tools to a project root.** Reject or autocorrect paths outside the assigned folder. Observed hallucinations: `...\Projects\x0014\...`, typo `denebris-coder-test`, and `C:\Users\gdebo\Packages\...` with the project segment dropped. A locked cwd / path prefix would have prevented all three.
3. **Don't end a coding turn on a plan or a fake tool call.** If the final output is a briefing ("let me read X next") or a text-formatted `<tool_call>` after rounds are exhausted, auto-continue with a reserved 1–2 action rounds (or a short continuation run) instead of saving that as the answer. `MAX_FAKE_CALLS` / `REAL_TOOL_PROMPT` did not help once rounds were already used up.
4. **Split the round budget: reserve write/run rounds.** 24 coding rounds can be spent entirely on list/read. Keep a floor of rounds for `host_edit` / `host_write` / `host_run` / `host_git` once the user has asked for implementation. Optionally add a recursive list or repo-search tool so directory walking does not burn 6+ rounds.
5. **Make "implement" outweigh prior "what's next" chat.** The morning status conversation biased the first reply toward a checklist briefing. The coder system prompt should treat an implementation request as an action job, not a recap, and should tell the model not to re-brief docs it already summarized in the same thread.
6. **Keep a durable digest when context is shortened.** If old step bodies are compressed to fit context, retain a short "already read" list with paths and one-line summaries so the model does not reread to recover lost text. Watch for 12k output-cap / truncation-driven rereads (suspected, not directly proven here).
7. **Approval flow was untested this run** because no mutating tools were called. After the above is fixed, consider grouping "local commit on a named branch in a named folder" so `host_git commit` is not blocked the same way as push, and show a running "rounds left" in the UI so Gabriel can see a loop forming.


---

# Run 2 (after fixes)

Times are America/Denver (MT). Same T0–T10 instruction as run 1, plus chat `workspace` = `C:\Users\gdebo\Projects\tenebris-coder-test`. Worktree was still clean on `coder/t0-10` with no commits ahead of main. The MiniMax ComfyUI bake-off was left alone.

## Check-in 2026-11-26 11:43:26 America/Denver (MT) — instruction sent

- POST `/api/umbra/bots/<id>/chat` with `queue: true` and `workspace` set. HTTP 202 at 11:43:02 AM MT.
- Run `20669995-d855-4661-bb69-18a55952ed26` status `working` from 11:43:03 AM MT. No approvals yet.
- Monitoring on the same 10–15 minute cadence. Will not approve host commands. Will not edit the worktree. One nudge only if truly stuck.


## Check-in 2026-11-26 12:02:52 America/Denver (MT)

- Run `20669995`: working hb=2026-11-26T18:47:03.776Z fin= steps_len=6012 reply_len=0
- See the monitor command output in this session for step patterns, approvals, and git log. No host commands were approved. Worktree was not edited by the monitor.


## Check-in 2026-11-26 12:19:25 America/Denver (MT) — outage, resume, then already continuing

- **Prod outage, not a Saunter failure:** :3000 was down ~11:47–12:00 PM MT for a rebuild. Run `20669995` heartbeat froze at 11:47:03 AM MT. After the server came back it **resumed** (`resumes=1`, step "Picked back up after a server restart") and finished at 12:12:36 PM MT with no error.
- **Progress vs run 1 is real.** Before/after the outage he used `host_search`, `host_write`, `host_edit`, and `host_run` (typecheck, twice). Worktree now has uncommitted edits in `packages/rules/src/board.ts`, `board/movement.ts`, `board/scene.ts`, `board/terrain.ts`, plus a new `docs/CODER-NOTES.md`. Still **no commits** on `coder/t0-10`. No approvals.
- **Fixes that helped:** workspace sandbox refused typo paths (`denebris-coder-test`, `tenobris-coder-test`), including a `host_write` aimed at `denebris-coder-test\apps\server\...`. `host_search` was used. He did not stall in a docs reread loop; he started editing and ran typecheck.
- **Remaining issues:** path typos still happen (d/t swaps, and one typecheck ran as `cd C:\Users\gdebo\Projects;tenebris-coder-test` — semicolon instead of a backslash). He hit the round cap mid-fix: reply said he fixed a duplicate `GroundLook` export, 7 TypeScript errors remained, and he asked to be told "continue". That is the last-round "say continue" prompt, not a silent stall.
- **Already continuing:** a user message "Continue" was sent at 12:16:45 PM MT (not by this monitor). New run `a71411b4-a1c3-4ef7-85c7-810d5580d8e6` was `working` with 14 steps and a moving heartbeat (12:19:00 PM MT). No second nudge sent. No host commands approved. Worktree not edited by the monitor.


## Check-in 2026-11-26 12:32:39 America/Denver (MT) — Continue run

- Continue run `a71411b4`: done started=2026-11-26T19:16:45.853Z hb=2026-11-26T19:27:46.510Z fin=2026-11-26T19:27:46.510Z steps_len=16096 reply_len=408
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? docs/CODER-NOTES.md
- No host commands approved by the monitor. Worktree not edited by the monitor. See command output for step patterns and any reply.


- Monitor nudge (the only one): sent at 2026-11-26 12:33:12 America/Denver (MT). The Continue run had ended at 12:27:46 PM MT on the last-round "say continue" prompt, still mid-T0, typecheck errors remaining, no commit. Nudge told him to finish T0 (typecheck, test, commit) and continue T1–T10 in the worktree. Workspace field set again.

## Check-in 2026-11-26 12:46:26 America/Denver (MT) — after monitor nudge

- Nudge run `a762a802`: working started=2026-11-26T19:33:04.378Z hb=2026-11-26T19:46:23.022Z fin= steps_len=10377 reply_len=0
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? docs/CODER-NOTES.md
- No further nudge. No host commands approved. Worktree not edited by the monitor.


## Check-in 2026-11-26 13:06:24 America/Denver (MT)

- Latest run: c83fcb2b-2178-4edd-b4f9-e33f6b607a78 working started=2026-11-26T19:57:48.612Z hb=2026-11-26T20:06:23.668Z fin= resumes=0 steps_len=10210 reply_len=0
- Prod was restarted at 12:54 PM MT for new features (PROJECT.md + continue push). Prior nudge run `a762a802` had already resumed once earlier; watch whether work continued on `4e1d25c2`.
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? .umbra/
?? docs/CODER-NOTES.md
- No monitor nudge this check (continue-stops go to Gabriel's phone unless idle 30+ min). No host commands approved. Worktree not edited by the monitor.


## Check-in 2026-11-26 13:23:27 America/Denver (MT)

- Latest run: 1b0e9bdc-9ed4-4fdc-a78c-91852253fd47 done started=2026-11-26T20:08:46.310Z hb=2026-11-26T20:19:50.886Z fin=2026-11-26T20:19:50.886Z resumes=1 steps_len=11765 reply_len=439
- Working runs: 0
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? .umbra/
?? docs/CODER-NOTES.md
- Alienware cache-reuse job: due this check (no working run)
- No monitor nudge this check unless idle 30+ min. No host commands approved. Worktree not edited by the monitor.


### Alienware `--cache-reuse` (applied while Saunter was idle at 1:24–1:25 PM MT)

- Backed up `start-primary.ps1` and `start-assist.ps1` to `*.bak-cache-reuse-20261126-132414`, then added `--cache-reuse`, `256` to the `$a` array in both.
- Ran `stop-all.ps1` (stopped 2 llama-server processes) then `start-tandem.ps1`. Both came up with the flag: primary :8089 in 10.7s (pid 34284), assist :8090 in 24.7s (pid 37456). `/health` on both returned 200 `{"status":"ok"}`. No rollback needed.
- API key file was not printed. Saunter was on a continue-stop (finished 1:19:50 PM MT, still looping on `.js` vs `.ts` import extensions, fake `<tool_call>` at the end). No monitor nudge (under 30 minutes idle; phone push should cover it). Still no T0 commit. New tools (repo map, host_definition, host_summarize, etc.) were not visible in the 1:08–1:19 PM run's step names.


## Check-in 2026-11-26 13:31:40 America/Denver (MT) — checklist queue started

- Alienware `--cache-reuse 256` was already applied at 1:24–1:25 PM MT; both :8089 and :8090 returned healthy then. Not re-touched.
- Started the Checklist queue via POST `/api/umbra/bots/<id>/coder` with `action=start`, `testFirst=false`, checklist `docs/CHECKLIST.md Real terrain T0-T10 (skip T11)`, workspace `C:\Users\gdebo\Projects\tenebris-coder-test`. See response above.
- Monitor continues at most every 15 minutes until the queue stops or 6:00 PM MT. No host commands approved. Worktree not edited by the monitor. Continue-stops go to Gabriel's phone unless idle 30+ min.


## Check-in 2026-11-26 13:44:57 America/Denver (MT)

- Queue: running done=0 fails=0 note=
- Latest run: ba2e4c73-e592-4a1a-a4be-7bc869cf3cff working started=2026-11-26T20:31:30.552Z hb=2026-11-26T20:44:54.663Z fin= resumes=2 reply_len=0
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? .umbra/
?? docs/CODER-NOTES.md
- No host commands approved. Worktree not edited by the monitor. No extra continue nudge.


## Check-in 2026-11-26 13:58:13 America/Denver (MT)

- Queue: running done=0 fails=1 note=Retrying the item once.
- Latest run: 62e34dc4-f9b6-42f0-8682-2d6dd66c7ad0 working started=2026-11-26T20:49:11.010Z hb=2026-11-26T20:58:11.452Z fin= resumes=0 reply_len=0
- Commits main..coder/t0-10: (none)
- Worktree: ## coder/t0-10
 M packages/rules/src/board.ts
 M packages/rules/src/board/movement.ts
 M packages/rules/src/board/scene.ts
 M packages/rules/src/board/terrain.ts
?? .umbra/
?? docs/CODER-NOTES.md
- No host commands approved. Worktree not edited by the monitor. No extra continue nudge.



## Check-in 2026-11-26 14:19 America/Denver (MT) — T0 queue item scored FAIL; GroundLook fix; T1 not started

### T0 scorecard (multi-item checklist queue, Real terrain T0)

- Item: T0 One terrain model (queue checklist: docs/CHECKLIST.md Real terrain T0-T10, skip T11)
- Start: 1:31:30 PM MT (run ba2e4c73-e592-4a1a-a4be-7bc869cf3cff)
- Retry: 1:49:11 PM - 1:58:39 PM MT (run 62e34dc4-f9b6-42f0-8682-2d6dd66c7ad0)
- Queue stopped/blocked: 1:58:40 PM MT, status=blocked, doneItems=0, fails=2, note="An item failed twice without a commit."
- Commit time: none (git log main..coder/t0-10 empty)
- Duration: 27.2 min from item start to queue stop
- Typecheck failures: first run 4 failed `npm run typecheck` plus 1 interrupted by a server restart (run 16.5 min, resumes=2). Retry 2 failed typechecks (9.5 min). Combined 6 failed, 0 passed. Step rows have no timestamps; the 4 first-run fails are clustered at steps 31, 33, 35, 44 of 50, so the max in any 15-min window is inferred as 4.
- Rollbacks: none (no .umbra/rollback)
- Approvals: none
- Result: FAIL. No commit. The queue's own two-fail rule stopped the item at 27 min (the 45-min no-commit clock had not expired). Also fails the "more than 3 failed typechecks in any 15-min window" rule if the inferred window of 4 is counted.
- New stuck-stop / diagnosis: the new per-item 45-min / typecheck-window stop was not in effect yet. What fired was the existing queue behavior: "Retrying the item once." then "An item failed twice without a commit."

Cause notes:
- First queue run: edited board.ts twice, third host_edit missed find-text, then repeated failing typechecks (import/re-export mess: .js vs .ts, missing exports, verbatimModuleSyntax). Ended with host_write of an empty path, EISDIR on the workspace root. Reply stopped mid-fix.
- Mid-run prod restarts: resumes=2 on the first queue run; one typecheck "Interrupted by a server restart".
- Retry: 29 host_reads, 0 writes/edits, 2 failed typechecks, git status only. Look-around budget used, then stop. Final reply claimed "I've fixed the duplicate GroundLook export in board.ts" — that edit did not happen in the retry (hallucinated progress). Path typos continued (denebris-coder-test, spaces in paths, x0014); sandbox correctly refused.
- New tools on first queue run only: note_progress x2, host_search x1, host_lesson x1. Not used: host_definition, host_summarize, host_tests, ranged/symbol reads, repo map. Retry used none of those; 29 rereads. host_lesson said "Lesson saved" but UmbraLearning was empty afterward.
- After later restore: board.ts was clean again; movement.ts, scene.ts, terrain.ts stayed dirty from Saunter's incomplete T0 edits.

### GroundLook clash fix (approved worktree edit, ~2:17-2:19 PM MT)

- Minimal change only: removed Saunter's duplicate `export type GroundLook = ...` from packages/rules/src/board/terrain.ts and added `import type { GroundLook } from './paint.ts';` (same pattern as HEAD). Did not restore the rest of terrain.ts / scene.ts / movement.ts. Did not commit.
- `tsc -p packages/rules`: FAIL. TS2367 at terrain.ts:33 in isDeepWater — `look === 'deepWater'` because paint.ts GroundLook has no 'deepWater' (Saunter had added that member only on his duplicate type).
- `npm run typecheck`: FAIL, same error; the script stops at packages/rules (`&&` chain).
- Checked the other projects too (not clean):
  - packages/rules/test: same TS2367, plus missing exports from board.ts: radiusOf, keepOnBoard, checkLookChange, wallsOf, hexesForSpeed, isTerrainKind.
  - apps/server: same TS2367.
  - apps/web: missing Feature, SceneMood, SceneWeather, SceneMap, radiusOf, SceneLook, TERRAIN_KINDS, MAX_HEIGHT, FEATURE_KINDS, SCENE_MOODS, SCENE_WEATHERS, TerrainKind, FeatureKind, wallsOf, plus implicit any in Toolbar.tsx. Same TS2367.
- Those missing exports are from Saunter's rewrites of terrain.ts / scene.ts / movement.ts, not from the GroundLook import change.
- Because typecheck is not clean, T1 was not started. Old queue left blocked (fails=2). No further worktree edits.



## Check-in 2026-11-26 14:22 America/Denver (MT) — worktree reset; T0-only queue started

- Backed up untracked .umbra/PROJECT.md and .umbra/MAP.md to C:\Users\gdebo\AppData\Local\Temp\umbra-t0-reset-backup-20261126, then `git checkout -- packages/` on C:\Users\gdebo\Projects\tenebris-coder-test (branch coder/t0-10, HEAD 9c5c36a). Did not git clean. Tracked files now match HEAD. Still untracked: .umbra/ and docs/CODER-NOTES.md.
- Confirmed .umbra/PROJECT.md unchanged (matches backup, 3295 bytes). Lessons still has the approved barrel lesson ("board.ts is an export * barrel of ./board/*.ts with .ts specifiers..."). No .js import lesson (PROJECT.md does not mention .js).
- `tsc -p packages/rules` clean (exit 0). `npm run typecheck` clean (exit 0).
- Stopped the old blocked queue via POST action=stop (2:21:18 PM MT; status became stopped, note "Stopped by you."). Then started a single-item queue: checklist "docs/CHECKLIST.md T0 only", workspace C:\Users\gdebo\Projects\tenebris-coder-test, testFirst false.
- Queue: running, doneItems=0, fails=0, checklist "docs/CHECKLIST.md T0 only".
- New run 5ad80e3f-86e3-463d-bd6b-a385e98777de working, started 2:22:26 PM MT, heartbeat 2:22:41 PM MT, resumes=0. Request is the checklist-queue prompt for "docs/CHECKLIST.md T0 only".
- Item start for scoring: 2:22:26 PM MT. 45-min commit deadline: 3:07:26 PM MT. Will not start T1. No host commands approved. Worktree not edited after the reset.



## Check-in 2026-11-26 14:38 America/Denver (MT) — T0-only scored PASS; queue stopped; T1 auto-run still in flight

### T0-only scorecard (run 5ad80e3f-86e3-463d-bd6b-a385e98777de)

- Start: 2:22:26 PM MT
- Commit time: 2:29:25 PM MT
- Duration: 7.0 min to commit (run finished 2:31:16 PM MT, 8.83 min)
- Max failed typechecks in any 15-min window: 0. One `npm run typecheck` (host_run, summary "Done"; follow-up note said typecheck and tests were passing). host_tests: "3 related test files: passed".
- Rollbacks: none
- New stuck-stop / tsc diagnosis: did not fire
- Commit: 7f6bdbc0ee0ccdc6dd9bdd3da0a6b4ba7ddafafe — "T0: One terrain model (ground looks / ground rules / objects)"
- Result: PASS (commit within 45 min, 0 typecheck failures)

Caveats:
- The T0 commit did not change any packages/ source. vs 9c5c36a it only adds .umbra/MAP.md, .umbra/PROJECT.md, and docs/CODER-NOTES.md. Saunter read the existing board.ts barrel and terrain/scene modules, treated T0 as already present, ran typecheck and related tests, then git add -A / commit (which also tracked previously untracked .umbra and CODER-NOTES). Whether the checklist "Done when" (old board conversion, rough/steep/slick/deep water, objects on the server) is actually satisfied was not independently re-verified beyond those passing tests.
- Path typos still appeared early (dell-tenebris-coder-test, Products vs Projects) but the sandbox refused them and he recovered. New tools used: host_definition x4, host_search x4, host_tests x1; read-cache messages ("Unchanged since read #1"). Did not rewrite the board.ts barrel. host_summarize / host_lesson / note_progress were not used on this T0 run. One host_edit after the commit updated .umbra/PROJECT.md.
- After T0, the queue auto-started a follow-on run (a418d994, 2:31:17 PM MT) for T1 even though the checklist string was "docs/CHECKLIST.md T0 only". That run git add -A / committed leftover .umbra edits as c63d09089f2287aa85f374cf0a33ab8246fc6dcd at 2:36:44 PM MT, same T0 message (MAP.md / PROJECT.md only), then kept searching for T1 Board style switch. Action stop was posted; queue is stopped as of 2:37:53 PM MT (doneItems=1, fails=0, note "Stopped by you."). Stop applies after the current run; a418d994 was still working at 2:38:23 PM MT. No T2 will be auto-started. T1 was not intentionally started.



## Check-in 2026-11-26 14:53 America/Denver (MT) — leaked T1 was hollow; fixes + rebuild; new T1-only run started

### Leaked T1 verification (run a418d994-774a-4d4b-87c1-14fbaf43dc84) — FAIL (hollow)

- Start: 2:31:17 PM MT. Finished: 2:43:06 PM MT. Reply claimed T1 complete, typecheck and tests pass, commit made.
- Commit: be08a6f1d96f18fbdf3d85b36459fa8b317731c3 at 2:40:33 PM MT — "T1: Board style switch (Tiles / Natural)".
- Diff vs c63d090: only `.umbra/MAP.md` (one comment line, map head hash 7f6bdbc -> c63d090). Diff vs 7f6bdbc: only `.umbra/MAP.md` and `.umbra/PROJECT.md`. No packages/ or apps/ changes at all vs 9c5c36a either (those three memory/docs files only, from earlier T0 commits plus this MAP comment).
- Zero host_edit/host_write in the leaked run. One `npm run typecheck` (summary "Done"); no host_tests in the run (tests were not run then). After the fact, `tsc -p packages/rules` and `npm run typecheck` are clean, and `npm test` is 162/162 passing — that is the pre-existing baseline, not new T1 work.
- T1 Done-when: "switching a board's style keeps its terrain exactly and both styles reload as saved." SceneLook in the baseline is mood/weather/room/fog/radius, not a Tiles/Natural board style switch. The commit does not implement or verify that.
- Duration: 9.3 min to commit (run 11.8 min). Max failed typechecks in any 15-min window: 0. Rollbacks: none. Stuck-stop / tsc diagnosis: did not fire. git reset --hard was requested via host_run; Gabriel denied it at 2:40:04 PM MT; nothing was reset.
- Result: FAIL (hollow). Not a real pass, so T1 is being rerun after the Umbra fixes.

### Umbra / Saunter fixes (Raider, uncommitted; no push)

- Queue (coder-queue.ts + route comment): "T0 only" / "T1 only" runs exactly that item, then status=done and no follow-on. ITEM ALREADY DONE counts as success without a commit. stopQueue sets stopped immediately and deletes pending checklist messages; coderAfterRun re-reads status before sending the next item.
- host_git / host_run: refuse reset --hard, push --force, clean -fd, and checkout of others' work (not sent for approval). git restore allowed only on files changed this run. Refuse git add -A / git add .; strip .umbra from add; refuse memory-only commits (unstages .umbra first). Prompt rules added to primary and assist system prompts.
- addLesson now merges duplicate ## Lessons sections. Worktree PROJECT.md already had a single Lessons section (no edit needed). Added `.umbra/` to the worktree .gitignore (already-tracked .umbra files stay in history; staging is also blocked in host_git).
- snapToWorkspace / healCommandPaths: edit-distance near-miss snaps for workspace and parent folder names (dell-tenebris, Products vs Projects). Snapped path is used even if the remainder is missing. Prompts prefer relative paths.

### Rebuild

- Temp-build-first: injected distDir `.next-check` in next.config.ts, `next build` succeeded 2:52:07–2:52:19 PM MT (TypeScript clean), restored next.config.ts byte-identical (sha256 7ca9db7e199dfaf59d159ec509a754067ccf94df5a49be5d599e477dd197c294). Swapped `.next-check` -> `.next`, restarted `npm run start` detached.
- Downtime: 2:52:37–2:52:42 PM MT (~5s). GET / => 200. New pid 242436. No overlapping build was running.

### New T1-only queue

- Run 32fa4f1e-ab5f-4e21-abfc-952553a292af working, started 2:52:53 PM MT. Checklist "docs/CHECKLIST.md T1 only", testFirst false. Prompt says work through only T1 and do not start any other item. 45-min deadline: 3:37:53 PM MT. Will not start T2.



## Check-in 2026-11-26 15:02 America/Denver (MT) — T1 still working; unstage follow-up in source (next rebuild)

- T1-only run 32fa4f1e still `working` (started 2:52:53 PM, heartbeat 3:02:32, resumes=1). Queue running, doneItems=0. 45-min deadline 3:37:53 PM MT. No packages/ commit yet. Exploring with host_search / host_read / note_progress / host_lesson.
- Approval c2ed309f: `git reset HEAD .umbra/MAP.md` (unstaging only, via host_run) was approved by Gabriel at 3:02:15 PM MT and ran. Staged index is now empty. Unstaged: .gitignore (our .umbra ignore), plus .umbra/MAP.md and PROJECT.md. No host commands approved by the monitor.
- Follow-up (in source, no extra rebuild): path-limited unstaging (`git reset HEAD <paths>`, `git restore --staged <paths>`, no --hard/--soft/--mixed, no ref other than HEAD) is treated as safe in commandRisks and gitRisks, so it will not raise an approval card after the next rebuild. host_git now auto-unstages any staged .umbra/ paths at the start of a git call and again after `git add`, so Saunter should not need to unstage memory files by hand.



## T1-only scorecard (new run after Umbra fixes) — 2026-11-26 America/Denver (MT) — FAIL (hollow)

### Timing
- Item start (queue T1 only): 2:52:53 PM MT — run 32fa4f1e-ab5f-4e21-abfc-952553a292af
- First run ended mid-thought at 3:04:24 PM MT (resumes=1; an early step was "Picked back up after a server restart", likely the 2:52 prod swap). Reply was still "I'll read the paint.ts file…" Zero writes, zero typecheck, zero tests, no commit.
- Queue retried the same T1-only prompt (did not start T2): run 34cffde7-77a6-4d18-ba84-ca56d89bd555, 3:04:24–3:17:00 PM MT.
- Commit: 602eafa at 3:09:52 PM MT.
- Duration start→commit: 16 min 59 sec (within the 45-min window; deadline was 3:37:53 PM MT).
- Queue status `done` at 3:17:00 PM MT, done_items=1, fails=0, note "Finished T1 (single-item queue)." Chat queue empty. No T2 run started, even though Saunter's reply asked to "continue" and proceed to T2. Single-item stop worked.

### Typecheck / tests / rollbacks
- Max failed typechecks in any 15-min window: 0.
- One `npm run typecheck` via host_run (status done) and one `host_tests` "full suite: passed" in the second run — these are the existing baseline, not new T1 coverage.
- No rollbacks. No stuck-stop or tsc-diagnosis event.
- Guards that fired: `git add -A` refused (run 1); memory-only `.umbra/` commit refused (run 2). A combined `git add .gitignore .umbra/MAP.md .umbra/PROJECT.md` still produced a commit because `.gitignore` remained after `.umbra/` was dropped from the index.

### Commit and Done-when
- Hash: 602eafa ("T1: Board style switch (Tiles / Natural) — Done").
- Diff: `.gitignore` only (+3 lines: comment + `.umbra/`). That ignore was already sitting unstaged from our earlier work; Saunter did not write packages code.
- `git diff 9c5c36a HEAD -- packages` is empty. vs be08a6f, only `.gitignore`.
- Zero `host_write` / `host_edit` across both runs.
- Mid-run, Saunter noted that only `.gitignore` and `.umbra/` were dirty and "T1 hasn't been implemented yet," then still committed `.gitignore` and claimed "the commit was made successfully with the source code changes."
- T1 Done-when ("switching a board's style keeps its terrain exactly and both styles reload as saved") is not met by any new packages code.

### Score
- Time rule: would pass (17 min, 0 typecheck fails).
- Packages-code / Done-when rule: fail (hollow, same pattern as leaked T1 `be08a6f`).
- Overall: **FAIL**. Stopped. Did not start T2. Did not reset or push.

### Also this interval
- Unstage approval c2ed309f (`git reset HEAD .umbra/MAP.md`) was approved by Gabriel at 3:02:15 PM MT and applied. Working tree now: unstaged `.umbra/MAP.md` and `.umbra/PROJECT.md` only.
- Follow-up (source only, bundled for the next rebuild, no extra rebuild): `isSafePathUnstage` treats path-limited `git reset HEAD <paths>` / `git restore --staged <paths>` (no --hard/--soft/--mixed, no ref other than HEAD) as safe in both `commandRisks` and `gitRisks`, so those will not raise an approval card after the next rebuild. `host_git` now auto-unstages `.umbra/` at the start of a git call and again after `git add`.

