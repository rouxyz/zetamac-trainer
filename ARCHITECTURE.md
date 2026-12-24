# Architecture

Zetadrill is a static, local-first PWA. There is no backend, no account and no network dependency at runtime. Once the files are cached, everything works offline: playing, question generation, analysis, history and backup. `RESEARCH.md` explains why this stack was chosen.

```
index.html               static shell + the game layer (always in the DOM, so focus works instantly)
src/
  core/                  pure logic, unit tested, no DOM
    types.ts             persisted record shapes
    skills.ts            skill taxonomy, carries/borrows, item difficulty, makeQuestion
    generate.ts          Zetamac presets + rules, seeded RNG, skill-targeted generators
    buckets.ts           the 30 problem types of a Normal game, with exact shares and generators
    methods.ts           quick methods, and the first step for one exact problem
    game.ts              the game state machine (clock injected)
    reminder.ts          when today counts as drilled, and the link that tells the iPhone
    stats.ts             median/quantiles, Wilson interval, OLS
  engine/                adaptive engine, unit tested, no DOM (see ADAPTIVE_ENGINE.md)
    rating.ts            SRT score, expected score, Elo update
    profile.ts           replay history → ratings, stats, status, trends, reviews, fatigue
    pace.ts              personal time model for any problem; projected Normal score
    trajectory.ts        learning curve, expected path, weekly goals, milestones
    leaks.ts             points on offer per problem type
    deck.ts              problem book: exact problems to bring back, and when
    coach.ts             all of the above in one object; recommends the next session
    planner.ts           sessions the user picks by hand, and calibration
    sampler.ts           plan → next question: re-tests, pace target, in-session adaptation
    insights.ts          post-session, weekly and monthly reports
  data/
    db.ts                IndexedDB wrapper (sessions, questions, kv)
    backup.ts            JSON export/import + validation
  ui/
    play.ts              binds Game to the game layer: input, focus, timer, visibility, saving
    results.ts           end-of-game screen and report
    store.ts             settings + cached history/profile, invalidated on every write
    charts.ts            SVG line/bar/scatter and the trajectory chart, with tooltips and table views
    sw-client.ts         service-worker registration and update prompt
    views/               home, progress, reminder, play setup, train, stats (lazy chunk), history, settings
  main.ts                boot, tab bar, hash router
sw.template.js           service worker; vite.config.ts injects the precache list + version
tests/                   Vitest: core, engine (with a simulated player), data (fake-indexeddb)
e2e/                     Playwright: gameplay, timer, negatives, offline, adaptive, backup
```

## Data model (IndexedDB `zetadrill`, version 1)

| Store | Key | Indexes | Contents |
|---|---|---|---|
| `sessions` | `id` (UUID) | `endedAt` | One `SessionRecord` per game: mode, label, score, attempted, errors, active time, interrupted and fatigue flags, settings or plan. |
| `questions` | `"<sessionId>:<idx>"` | `sessionId`, `shownAt` | One `QuestionRecord` per attempted question (see `ADAPTIVE_ENGINE.md` §1). |
| `kv` | string | – | `settings`, plus `draft` (answers of a game in progress, written when the app is backgrounded). |

**Storage rules:**
- **Integrity.** A finished game is written in **one transaction** (session plus all its questions), with stable ids. A retry, or importing the same backup twice, can never create duplicates.
- **Derived data.** Skill ratings, trends, review schedules, forecasts, weekly goals and the problem book are **not stored**. They are recomputed from the history (deterministic replay), so they cannot drift from it.
- **Schema changes.** Bump `DB_VERSION`, add an `onupgradeneeded` step, and bump `BACKUP_VERSION` if the export shape changes. Import rejects backups from newer versions.

## Game loop and timing

`Game` (`src/core/game.ts`) is a pure state machine with injected `now()` (monotonic) and `wall()` clocks.

- **Countdown.** It is a fixed deadline, `start + duration`. It does not count down by accumulating ticks, so a slow frame cannot stretch the game. The display shows `ceil(remaining / 1000)`, like Zetamac. Pausing moves the deadline forward by the paused time.
- **Response time.** The UI sets the question text and calls `markVisible()` from the next `requestAnimationFrame`, which is when the frame containing the question is painted.
- **Answer checking.** Every `input` event calls `game.input(value)`. A correct value scores at once and the next question is set in the same event handler. Questions are generated synchronously in microseconds, so there is no delay between questions.
- **Backgrounding.** `visibilitychange` to hidden or `pagehide` triggers three things:
  - the game pauses;
  - the current question is marked unreliable;
  - the answers so far are written as a `draft`.

  If iOS kills the page, the next launch saves the draft as an interrupted session, so completed answers are never lost.
- **Saving.** When a game ends, it is saved with up to 3 retries. The results screen appears immediately and reports whether the save succeeded.

## iOS input design

The answer field is a real `<input inputmode="numeric" pattern="[0-9]*">`, so iPhone shows its own number pad, exactly like the reference screenshot.

- **Gesture focus.** iOS only opens the keyboard when `focus()` runs inside a user gesture. Every Start, Play again and Resume runs `startGame` synchronously in its tap handler. The game layer already exists in the DOM, so `focus()` is the last synchronous step. No `await` comes before it.
- **No return key needed.** The number pad has none, and answers auto-submit when correct.
- **No minus key.** The ± button (shown only when negative answers are possible) toggles the sign. It calls `preventDefault()` on `pointerdown`, so the field keeps focus and the keyboard stays open.
- **Keeping focus.** Any tap on the game screen re-focuses the field inside that tap. `touchmove` is cancelled, and the body is `position: fixed` during play.
- **Keyboard layout.** The game layer's height and top follow `visualViewport`, so the problem stays centred in the area above the keyboard.
- **No zoom.** The input font is at least 16 px.

## Scrolling reminder

A web app cannot see which other apps are open, and iOS gives it no way to schedule an alert without a push server. The iPhone's own Shortcuts app can do both, so the work is split:

- **The phone** runs a shortcut when X or TikTok opens. It compares a small text file with today's date and starts a timer if they differ. A timer, not a "wait" step, because Shortcuts stops counting waits after a few minutes in the background.
- **Zetadrill** writes that file, by opening `shortcuts://run-shortcut?name=Zetadrill Done&input=text&text=<yyyy-MM-dd>`. It has to be a link the user taps.

Nothing goes online, so the app still has no backend. As an optional extra the guide can swap the timer for a real call: the *shortcut* sends one web request to the third-party /call-me service. Zetadrill only builds the text to paste, and never stores the number or contacts the service. The setup steps are in the app because iOS only imports shortcuts that were signed on an Apple device.

## Offline and updates

**Precaching.** At build time `vite.config.ts` lists every emitted file plus the icons and manifest. It writes them into `sw.js`, with a version derived from a content hash.

**Install.** The worker precaches everything. When activated, it deletes old `zetadrill-*` caches.

**Fetch:**
- **Navigations** get the cached `index.html`.
- **Same-origin GETs** are served cache-first, with a network fallback that also updates the cache.
- **Lookups** use `ignoreVary`. Hosts often send `Vary: Origin`, and module-script requests carry an `Origin` header, so without it offline loads fail. An e2e test caught this.

**Updates.** A new worker installs and **waits**. The page shows "Update ready — tap to reload", and only that tap posts `SKIP_WAITING`. The page reloads only after the user accepts, never on first install, and the button does nothing during a game. Standalone apps check for updates when brought back to the foreground.

## Performance notes

- **Bundle size.** The main bundle is about 40 KB gzipped, with no runtime dependencies. Analytics is a separate chunk of about 3 KB, loaded when the Stats tab opens.
- **Light game screen.** It updates 4 text nodes. The timer only touches the DOM when the displayed second changes.
- **Analytics cost.** The profile and coach are rebuilt from the whole history after each game: about 60 ms for 2,000 answers and 400 ms for 24,000, measured on a server, so slower on a phone. It runs after the results screen is already showing. If it ever becomes noticeable, move it to a worker.
