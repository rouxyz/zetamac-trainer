# Architecture

Zetadrill is a static, local-first PWA with no network dependency at runtime. An optional account adds a small server that holds an encrypted copy for other devices (see Accounts and syncing). The same server counts how many devices use the app. Once the files are cached, everything works offline: playing, question generation, analysis, history and backup. `RESEARCH.md` explains why this stack was chosen.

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
    stats.ts             median/quantiles, Wilson interval, OLS
  engine/                adaptive engine, unit tested, no DOM (see ADAPTIVE_ENGINE.md)
    rating.ts            SRT score, expected score, Elo update
    profile.ts           replay history → ratings, stats, status, trends, reviews, fatigue
    pace.ts              personal time model for any problem; projected Normal score
    trajectory.ts        learning curve, expected path, weekly goals, milestones
    leaks.ts             points on offer per problem type
    typo.ts              slips of the finger, told from mistakes
    deck.ts              problem book: exact × and ÷ problems to bring back, and when
    coach.ts             all of the above in one object; recommends the next session
    planner.ts           sessions the user picks by hand, and calibration
    sampler.ts           plan → next question: follow-ups, pace target, in-session adaptation
    insights.ts          post-session, weekly and monthly reports
  account/
    crypto.ts            password → keys; encrypting and compressing games
    sync.ts              the sync algorithm, independent of browser and server
    account.ts           create, log in, log out, and when to sync
    share.ts             sending and withdrawing what people choose to share
    count.ts             counting how many devices use the app
    api.ts               requests and error messages
  data/
    db.ts                IndexedDB wrapper (sessions, questions, kv)
    backup.ts            JSON export/import + validation
  ui/
    play.ts              binds Game to the game layer: input, focus, timer, visibility, saving
    results.ts           end-of-game screen and report
    firstGames.ts        what home and results show until the coach has enough answers
    store.ts             settings + cached history/profile, invalidated on every write
    charts.ts            SVG line/bar/scatter, the trajectory chart and the number line, with tooltips and table views
    skins.ts             the list of themes
    skins/               base.css: what the themes share, and the theme picker; then one file for each theme
    readout.ts           how each theme shows a score
    fonts/               the themes' lettering, and its licence
    pictures.ts          people's own pictures: making them smaller, keeping them, showing them
    style.css            the Classic look, and the layout of everything
    sheet.ts             panels that come up by themselves: when, how often, one at a time
    install.ts           the Home Screen guide
    sharing.ts           asking whether to share, in Settings and after a couple of games
    sw-client.ts         service-worker registration and update prompt
    views/               home, progress, account, play setup, train, stats (lazy chunk), history, settings, appearance
  main.ts                boot, tab bar, hash router
  old-safari.ts          the two functions Safari 15.0 lacks; imported before everything else
server/                  account server: accounts.ts (logic), captcha.ts, worker.ts (Cloudflare entry), dev.ts (local)
sw.template.js           service worker; vite.config.ts injects the precache list + version
tests/                   Vitest: core, engine (with a simulated player), data (fake-indexeddb), looks
scripts/                 run by hand: forecast against real games, coach against plain play in simulation
e2e/                     Playwright: gameplay, timer, negatives, offline, adaptive, backup, themes and pictures
```

## Data model (IndexedDB `zetadrill`, version 1)

| Store | Key | Indexes | Contents |
|---|---|---|---|
| `sessions` | `id` (UUID; with `-<answers>` for part of a game) | `endedAt` | One `SessionRecord` per game: mode, label, score, attempted, errors, active time, interrupted, paused and fatigue flags, settings or plan. |
| `questions` | `"<sessionId>:<idx>"` | `sessionId`, `shownAt` | One `QuestionRecord` per attempted question (see `ADAPTIVE_ENGINE.md` §1). |
| `kv` | string | – | `settings`, `draft:<game id>` (answers of a game in progress), and with an account `account`, `owner`, `settingsAt` and `deletions`, plus `restored` after an import. `picture:home` and `picture:play` hold people's own pictures. Only `settings` goes into a backup file. |

**Storage rules:**
- **Integrity.** A finished game is written in **one transaction** (session plus all its questions), with stable ids. A retry, or importing the same backup twice, can never create duplicates.
- **Lost connection.** Browsers can close the database under a running page: iOS stops the process behind IndexedDB when it wants the memory, and any browser may when storage is cleared. The connection's `close` event makes the next read or write open a new one, so the next save works.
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

  If iOS kills the page, the next launch saves the draft as an interrupted session.
- **Paused is not interrupted.** The clock stops and the question is hidden, so a game that is paused and then played to the end counts like any other, and History marks it "paused". Only a game that ended early is "interrupted", and left out of scores. Up to version 1.9.0 one pause was enough for that. `asPlayed()` (`src/core/played.ts`) puts those games right whenever they are read, going by the active time saved with them. What is stored does not change.
- **Left, closed or killed mid-game.** A page that is going away cannot be relied on to save: WebKit drops database writes started at that moment, whether the player went back to another site, reloaded, or closed the tab. So the draft is also written during the game, soon after each answer: within 0.1 s for the first few, 1 s at 50 answers, 2 s at 100, and never more than 5 s. Answers given in that last moment can be lost; Chromium saves those too when the page is left. Going back *within* the app during a game changes the address but keeps the game.
- **Two windows.** Each running game has a draft of its own. A window that opens cannot tell whether a draft's game is still on in another tab, so it recovers it either way: that tab may be killed later. The recovered part gets an id of its own (`<game id>-<answers>`), and is deleted in the transaction that saves the whole game. A saved game therefore never changes under its id, which syncing relies on.
- **Saving.** When a game ends, it is saved with up to 3 retries. The results screen appears immediately and reports whether the save succeeded.

## The first games

People arriving from a link in another app decide within seconds, so `ui/firstGames.ts` changes the home and results screens until the coach is ready. `docs/first-visit/` has the reasons, with screenshots from before and after.

- **A short game first.** Until any game longer than 30 seconds has been finished, home offers "Play for 30 seconds" above the full game. It is an ordinary standard game with the current rules and a shorter clock, so it has its own label, never mixes with 120-second scores and never counts as a checkpoint. Its answers count towards the coach like any others.
- **Until the coach has enough answers** (`needsCalibration`), home shows how far off it is instead of the calibration plan. On a later day it also shows up to two misses or slow answers from the last day, each with a quicker first step. The results say how the score compares, show the misses and slowest answers that have a quicker first step, and offer smaller numbers to someone who is stuck. After that both screens are the usual ones.
- **Blocked storage.** If IndexedDB cannot be opened, home says that games will not be kept and still lets people play.

## iOS input design

The answer field is a real `<input inputmode="numeric" pattern="[0-9]*">`, so iPhone shows its own number pad, exactly like the reference screenshot.

- **Gesture focus.** iOS only opens the keyboard when `focus()` runs inside a user gesture. Every Start, Play again and Resume runs `startGame` synchronously in its tap handler. The game layer already exists in the DOM, so `focus()` is the last synchronous step. No `await` comes before it.
- **No return key needed.** The number pad has none, and answers auto-submit when correct.
- **No minus key.** The ± button (shown only when negative answers are possible) toggles the sign. It calls `preventDefault()` on `pointerdown`, so the field keeps focus and the keyboard stays open.
- **Keeping focus.** Any tap on the game screen re-focuses the field inside that tap. `touchmove` is cancelled, and the body is `position: fixed` during play.
- **Keyboard layout.** The game layer's height and top follow `visualViewport`, so the problem stays centred in the area above the keyboard. iOS ignores the manifest's portrait setting, so there is a flatter layout for a phone on its side.
- **No zoom.** The input font is at least 16 px.

## Themes and pictures

**Classic is the default and has no theme file.** It is `style.css` alone, in dark or light. The other themes (`SKINS` in `ui/skins.ts`) put their name on `<html>` as `data-skin`, and every rule in `ui/skins/` hangs on that, so nothing there can change Classic. The exceptions are the theme picker and picture settings at the end of `base.css`, and `.digit`, one digit of a score. Classic uses those too.

**No flash.** `applyTheme` in `store.ts` also writes the choice to `localStorage` (`zd-theme`, `zd-skin`). A few lines in `index.html` read it before anything is drawn. A theme this version does not know, for example after going back to an older one, becomes Classic.

**Making a theme:**
1. Add it to `SkinId` and `SKINS`: name, a short note, and `ground`, the page colour for the browser's own bars. It has to be the same as `--bg`; a test compares them.
2. Add `skins/<name>.css` and import it in `main.ts` after `base.css`. It sets the values below for `:root[data-skin="…"]` and for `[data-for="…"]`, its card in the theme picker, which is drawn in the theme's own look.
3. Give it a readout in `readout.ts`, and a line in the table there. That is the drawing of the last score on Home. The numbers in it are always real, and screen readers get one plain sentence instead.

| Values | What they set |
|---|---|
| `--bg`, `--fg`, `--surface`, `--line`, `--accent`, `--good`, `--bad` … | Colours, the same names as in Classic. `.chart` takes `--series-1` and `--series-2`. |
| `--font`, `--display`, `--display-w` | Lettering for text, and for headings, numbers and buttons. |
| `--ground`, `--ground-size`, `--ground-x` | The pattern on the page. |
| `--b1-ink`, `-fill`, `-border`, `-shadow` | The main buttons. `--b2-…` is the same for the others. |
| `--b-radius`, `--b-clip`, `--b-press` | The shape of all buttons, and what they do when pressed. The shape is drawn behind the words, so that a cut-out one does not cut off the focus ring. |

Anything more than a value is drawn in the theme's own file. The name of the page is on its container (`data-page`), for what one page needs on its own. Home puts the score first in a theme and leaves out the tiles that would repeat it. "You now", "where you should be" and the goal stand on a number line there (`numberLine` in `charts.ts`). The progress chart is the same in every theme, in both of its forms: by day, and by week after 35 days.

**The play screen** stays Classic in a theme until `playSkin` is on (`data-play-skin`). Until then `.game` sets Classic's values again for everything inside it. When it matches, only colours and lettering may change: a test checks that every part keeps its place and size, upright and on its side.

**Pictures.** `pictures.ts` draws the chosen file onto a canvas, at most 1,600 pixels on its long side, and keeps the JPEG as bytes in `kv`. That also leaves out where and when a photo was taken. One goes behind the pages (`#backdrop`, on Home or everywhere) and one behind the game, where it stays put when the keyboard opens. Both are layers of their own, so opacity never touches the text. Text on a picture gets a rim of the page colour, and cards and charts a ground (`data-picture`).

**What stays with the device.** The settings named in `LOOKS` in `store.ts` (theme, play screen, both opacities, picture on every page) and the pictures themselves. Changing them does not count as a change to the settings: nothing is sent, and nothing from another device replaces them. The settings are in a backup file, the pictures are not. "Log out and clear this device", and someone else logging in in place of the last person, delete the pictures in the same transaction as the games. "Reset app" deletes everything.

**Fonts** are the Latin parts of Klee One, M PLUS Rounded 1c, Zen Antique, Big Shoulders Display, Barlow Semi Condensed and Courier Prime, about 170 KB in all. All are under the SIL Open Font License 1.1 (`ui/fonts/LICENSE.txt`). They are part of the build like any other file, so the service worker keeps them and themes work offline.

## Accounts and syncing

**Keys.** The device stretches the password (PBKDF2, 600,000 rounds, salted with the username) and splits the result into two unrelated keys. One is sent as proof of log-in, and the server stores only a salted hash of it. The other never leaves the device: it unlocks a random data key, which encrypts the games. Changing the password re-locks the data key, so nothing has to be uploaded again. A forgotten password cannot be recovered.

**What is synced.** Each game with its questions is one item, compressed and encrypted (AES-GCM, bound to its id). Settings are one more item, newest wins; how the app looks stays with the device (see Themes and pictures). A change is always stamped later than the settings it replaces, so a device whose clock is behind is not ignored. What is sent is read from storage, and a tab only stores what was changed in it, so two tabs do not undo each other's changes. Ratings, forecasts and goals are not synced because every device rebuilds them from the games.

**Algorithm (`sync.ts`).** The server numbers items per account as they arrive. A device asks for everything after the last number it saw, then sends what the server lacks. Rules that keep games safe:
- Games are stored before they are noted as synced, so a crash can only cause a repeat, never a loss.
- Only games the user deleted are deleted elsewhere. The ids are recorded in the same transaction as the deletion. Any other missing game is fetched again.
- A deleted game stays deleted, even if an old device still has a copy. Importing it from a backup file brings it back on every device: the import notes its id (`restored`), and the upload asks the server to take it back. A game that is here although this device had already carried out its deletion must have been imported too (version 1.7.2 kept no note), and is treated the same way.
- Games can be deleted or imported in the middle of a sync, or in another tab. So the three lists (games here, deletions, imports) are read in one transaction, and storage checks them again in the transaction that adds or removes a game.
- "Log out and clear this device" removes games only if the server has said it has every one of them, and the latest settings, checked in the same transaction. It removes unfinished games as well (`draft`, and any key that begins with `draft:`), as does logging in as someone else. It also removes people's own pictures.
- Where it is unclear what came last, the game stays. One case is known: a device imports a game, the server's answer is lost, and another device then deletes the game before the first one has synced again. The first device cannot tell that deletion from the one before the import, so the game comes back and has to be deleted once more.

- An item that cannot be read is skipped and noted. It may come from a newer version of the app (a new kind of game, say), so everything is looked through again after an update.

`tests/sync.test.ts` runs three devices through hundreds of random steps with lost requests, lost answers, crashes, a second tab, imports, and changes in the middle of a sync.

**When.** After each game, on opening or returning to the app, on reconnecting, and never during a game.

**Sharing (optional).** `engine/share.ts` builds what is shared, `account/share.ts` sends it, and the server rebuilds it from checked values so that nothing undocumented can be stored. There are two levels: averages (one `stats` row per person) and everything (also one `shared_games` row per game).

- *Ids.* A random sharing id lives in the shared settings, so two devices on one account count once. Games are keyed by a one-way mix of that id and the game's own id, because the account server also sees game ids and the two must not match up. Days are shifted by an offset derived from the sharing id.
- *Withdrawing.* Sharing less deletes everything under the old id and starts again under a new one. The server remembers finished ids and refuses them, and a device that is refused switches sharing off. So a device that was offline cannot bring data back, even if its settings are the newer ones. Requests run one at a time so that a deletion is never overtaken.
- *Choice.* Backup files leave the choice out, and the next person to log in on a device starts with it off. People who chose averages before "everything" existed stay on averages.
- *Reading it.* `SELECT data FROM stats` and `SELECT k, data FROM shared_games`. A game's `q` holds one array per question: operation (0 add, 1 subtract, 2 multiply, 3 divide), a, b, ms, ms to first key, flags (1 solved, 2 timing reliable), pace target, then wrong entries; -1 means none. Order a person's games by `d`, then `n`.

*Asking.* `ui/sharing.ts` brings the question up once two games are saved, or on a later visit if the Home Screen guide has already come up on this one (see Sheets below). Any answer is final. Closing it without one brings it back once, a week later (`localStorage`, `zd-share`).

**Counting players (`account/count.ts`).** While the app is on screen it posts `/here` on opening and every 4 minutes, and `gone` when it is closed or put away, which takes it out of "here now" at once. That goes as a beacon. When the page itself is going away the service worker sends it too, because Chrome then drops the page's own. It sends the UTC day number, a random code made fresh each day, and `gap`: days since this device was last counted, at most 30, or null if it never was. The server keeps the codes until soon after the day has ended, at most two days (`here`; a daily run deletes them even if nobody opens the app), and otherwise only numbers of devices per day and gap (`days`).

- *Why `gap`.* A week's visitors are everyone whose first visit that week falls in it, and a visit is the first if the one before it was longer ago than the week began. So unique counts for up to 30 days need no lasting id. `tests/server.test.ts` checks this against the truth over 75 simulated days.
- *What it counts.* Devices rather than people: a phone and a laptop are two, and so are Safari and the Home Screen app on one iPhone. Offline play is not seen. Someone who chooses "Leave me out", closes the app and later opts back in is new again, because nothing about them is kept. Automated browsers are left out.
- *Reading it.* For day `D` (days since 1970) and a period of `N` days: `SELECT SUM(n) FROM days WHERE day > D-N AND (gap < 0 OR day - gap <= D-N)`. New devices so far: `SELECT n FROM days WHERE day = 0`. Here now: rows in `here` with `seen` in the last 5 minutes (0 once they have left; the 5 minutes cover lost signal and crashes).
- *Slow clocks.* A device 15 minutes or more behind that is open on both sides of midnight UTC can be counted two or three times that day, because the clean-up just after midnight has deleted its code and it sends the same one again.
- *Failure.* If the server cannot be reached nothing is shown and nothing is queued; the next try, or the next day's `gap`, puts it right.

**Limits** (all in `server/accounts.ts`). Log-in attempts are limited per name and per address, sign-ups, captchas, password changes and shared games per address, and accounts in total. Attempts to delete an account are limited only for that account, so nobody else at the same address can stand in the way. Daily limits follow the UTC day, like Cloudflare's own.

- *Space and rows.* The free plan writes 100,000 rows a day and holds 500 MB. One account can send 4,000 games or deletions a day (a longer first upload carries on the next day) and hold 40 MB, or 10 MB once the database is nearly full. One address can send 6,000, from any number of accounts. Deletions go in requests of their own, have a little more room each day, and are taken however full an account is.
- *Addresses.* An IPv6 connection (the first 64 bits) counts as one address. So a school shares one allowance on IPv6 as it always has on IPv4: 40 sign-ups, and 1,200 single games, a day. What is over the limit stays on the device and goes the next day. Until then "Log out and clear this device" is refused, also on a shared computer, because the account does not have every game yet.
- *What the counters hold.* Scrambled addresses and names, never as sent. The value for an address is a different one for accounts, for sharing and for the player count, numbers go up in steps, and times are whole hours or days. Otherwise a counter could show whose shared games are whose. The rows go the next night. Until then, someone with the database could still work out an IPv4 address by trying them all, since the secret behind the scrambling is stored there too.
- *What is still possible.* One address at every limit writes about 50,000 rows a day, with some 19,000 requests from 40 accounts (measured). So two such addresses, or seven that only upload, can use up the day: log-ins and syncing then stop for everyone until midnight UTC, and nothing is lost. Nine can use up the day's sharing. And 100,000 requests of any kind end the day whatever this code does, since the free plan answers no more. One account can use up the 5 million rows that can be read a day with about 25,000 sync requests. About 40 full accounts would fill the database. Someone with a larger IPv6 network has many addresses. Two addresses can use up the 100 log-in tries an hour for one username, which locks its owner out of logging in on a new device for that hour; devices already logged in are not affected.
- *Captcha.* A picture works once. It deters casual bots; it would not stop a determined one.

## Offline and updates

**Precaching.** At build time `vite.config.ts` lists every emitted file plus the icons and manifest. It writes them into `sw.js`, with a version derived from a content hash.

**Home Screen guide.** `ui/install.ts` picks the steps from the browser's user agent and brings them up on the home page, for phones only: once, once more a week after "Not now", and never in the installed app. Inside another app, the results of the first games link to it as well, because people who leave from there would never see it and come back to nothing. It remembers this in `localStorage` (`zd-install`, see `ui/sheet.ts`). Where the browser offers one-tap installing (`beforeinstallprompt`, Android), a button replaces the steps.

**Sheets.** The guide and the question about sharing are panels that come up by themselves (`ui/sheet.ts`). They wait until a game has been played since the app was opened, so nothing stands between arriving and playing. Only one comes up per visit, and never over a game or its results.

**Install.** The worker precaches everything. When activated, it deletes old `zetadrill-*` caches.

**Fetch:**
- **Navigations** get the cached `index.html`.
- **Same-origin GETs** are served cache-first, with a network fallback that also updates the cache.
- **Lookups** use `ignoreVary`. Hosts often send `Vary: Origin`, and module-script requests carry an `Origin` header, so without it offline loads fail. An e2e test caught this.

**Updates.** A new worker installs and **waits**. The page shows "Update ready — tap to reload", and only that tap posts `SKIP_WAITING`. The page reloads only after the user accepts, never on first install, and the button is hidden during a game. Standalone apps check for updates when brought back to the foreground.

## Performance notes

- **Bundle size.** The main bundle is about 60 KB gzipped and the styles about 15 KB, with no runtime dependencies. Themes add about 170 KB of fonts, fetched once by the service worker. Analytics is a separate chunk of about 3 KB, loaded when the Stats tab opens.
- **Light game screen.** It updates 4 text nodes. The timer only touches the DOM when the displayed second changes.
- **Analytics cost.** The profile and coach are rebuilt from the whole history after each game: about 60 ms for 2,000 answers and 400 ms for 24,000, measured on a server, so slower on a phone. It runs after the results screen is already showing. If it ever becomes noticeable, move it to a worker.
