# Testing

## Automated: run on every change

`npm run check` runs the type check, the unit tests, the build and the end-to-end tests.

To test two copies of the repository at once, give each its own ports: `APP_PORT=4183 ACCOUNTS_PORT=8809 npm run check`. A run with its own ports never reuses a server that is already running.

**Unit tests: `tests/`, Vitest, 136 tests.**

| File | Covers |
|---|---|
| `core.test.ts` | **Arithmetic.** Every preset generates only correct integer questions; Zetamac normal ranges hold; negatives appear only when enabled; division is always exact; invalid settings are rejected. |
| | **Generators.** Every skill generator produces questions in its own skill, and difficulty targeting works. |
| | **Classification.** Carry and borrow counting, tags, and problem-size ordering. |
| | **Game engine.** Scoring and auto-advance; wrong-entry recording without double counting; the sign wait; a countdown that ends exactly at zero; pause excluded from both the timer and response times; unreliable flags; unsolved questions at time-up; duplicate submissions ignored. |
| `engine.test.ts` | **Rating maths.** Monotone, odd and bounded functions with a working inverse; ratings that settle. |
| | **Weakness detection**, using a simulated player with planted weaknesses: an accuracy weakness leads to an untimed accuracy plan; a slow category leads to a speed plan on that category; a single slow times table leads to a plan targeting that table; a small unlucky sample is not called inaccurate, and a harder problem mix is not called a decline. |
| | **Calibration** is used when data is insufficient, and skills are never judged below 15 answers. |
| | **Trends and reviews.** One bad session is not deterioration but two are; fatigue-flagged sessions count as a dip; spaced-review intervals expand and stay capped. |
| | **Profile.** Deterministic, and independent of input order. |
| | **Fatigue** detection, and **sampler** focus share and in-session adaptation. |
| | **Reports.** No improvement claimed from tiny samples; a real speed-up is reported; weekly reports work. |
| `coach.test.ts` | **Problem types** cover a Normal game exactly once with the right shares. **Methods:** the first step always works out to the right answer. |
| | **Pace model** finds what costs this user time; the projected score is right even from sessions that were nothing like a Normal game. |
| | **Trajectory.** Forecast direction and widening, ahead and behind, a weekly goal that cannot move mid-week, and sparse or massed history. |
| | **Problem book** scheduling. **Coach:** picks the costliest types, asks for checkpoints, switches to method work only for good reasons, and does not get stuck on accuracy work. |
| | **Coach sessions.** Normal-range questions only, re-tests, a pace target that settles near two in three, worked steps that fade. |
| `learner.test.ts` | **Whole programme** on a simulated learner (`tests/learner.ts`): the coach is never much worse than plain Normal games, the projection tracks the learner's true level, and forecasts catch most learners. It says nothing about how fast a real person improves. |
| `server.test.ts` | **Account server** over SQLite: unique names, right and wrong passwords, one try per captcha, guessing limits (also for one IPv6 connection with many addresses), what one account or address can use of the free plan, deletions that go through when nothing else does, counters that tie nothing shared to a log-in, password change, deletion without a trace, separate accounts, paging, malformed uploads, other sites. |
| | **Counting players:** once a day each even if an answer is lost, daily, weekly and monthly numbers that match the truth over 75 simulated days, no trace of a device after two days, whatever its clock says and even if nobody opens the app, and limits. |
| `share.test.ts` | **Sharing:** averages and whole games contain only the documented fields, every kind of game the app can make is accepted by the server unchanged, and a backup file cannot switch sharing on. |
| `install.test.ts` | The **Home Screen guide** picks the right steps for 17 kinds of browser. |
| `sync.test.ts` | **Encryption** and **syncing** between simulated devices and the real server code, including lost storage, lost answers, crashes, games from a newer version of the app, very long games, a first upload over the day's limit, a game imported at every single moment of a sync, and hundreds of random steps. |
| `account.test.ts` | **A whole device** (`tests/device.ts`: the app's own storage, settings, account and sharing code against the real server code) when things go wrong half way: the app closed at a bad moment, lost answers, two tabs, offline, clocks that disagree, updating from version 1.7.2. |
| `data.test.ts` | **IndexedDB** (fake-indexeddb): atomic, idempotent saves, also after the browser has closed the database; deleting one session; reset statistics vs reset all. |
| | **Backup.** Export→import round trip; malformed, newer-version, tampered and orphaned files are rejected, and so are plans or game settings the app could not open; skill tags are recomputed. |

**End-to-end tests: `e2e/`, Playwright, Chromium with iPhone 15 Pro emulation.** They cover:
- a quick-start game: the input is focused, answers auto-advance, it saves, appears in History and survives a reload;
- wrong-answer highlight, and that a game never shows the answer;
- a custom 5-second countdown ending the game, also when a key is pressed at the very moment time runs out;
- keys pressed while paused not being left behind in the answer box;
- the ± key for negative answers, which also keeps focus;
- **offline:** the service worker takes control, then a reload and a full game while offline;
- the adaptive flow: calibration, the override to an untimed accuracy session, and the report;
- export → reset → import (replace) restoring the data;
- every tab rendering without errors;
- the Progress page, and the forecast moving with the planned days per week;
- accounts, with two browsers as two devices: sign-up checks, log-in, games and deletions crossing over, password change, log-out and account deletion;
- a coach session: pace bar, first step after a miss, the miss coming back, and the report;
- standard games showing none of that help;
- sharing: nothing sent while off, the exact content shown, no log-in, ids or dates attached, once a day, deleted when choosing less, and switching off on one device reaches another that was offline;
- being asked about sharing: only after the second game, never over a game or its results, after the Home Screen guide, final once answered, and nothing sent before that;
- counting players: exactly what is sent, a new number each day, leaving and coming back as the same visitor, and "Leave me out" stopping it;
- the Home Screen guide: when it comes up and when it does not, the Android one-tap button, and opening the page inside another app.

**Not covered by automation:** real WebKit and iOS behaviour. That means the system keyboard, Home Screen install, iOS storage policy and suspension. Use the checklist below.

## Manual checklist: real iPhone, Safari and Home Screen

Record the date, iOS version and result for each item.

**Install and offline:**
- [ ] In a fresh Safari tab the Home Screen guide comes up, and its button names match what Safari shows. Follow it. The icon and name are right, and the app opens full-screen with a black status bar.
- [ ] Turn on Airplane mode, then cold-launch the app: it opens, and a game can be played and saved.

**Game layout and keyboard:**
- [ ] Tap Start: the number pad opens immediately (no second tap). The layout matches the reference: Time, Score, problem and Answer box centred above the keypad.
- [ ] Answering is instant, with no visible lag between questions over a full 120 s game.
- [ ] Tapping the empty area of the game screen keeps or brings back the keyboard.
- [ ] The page never scrolls or bounces during play.
- [ ] With "With negatives": the ± key toggles the sign and the keyboard stays open.

**Coach sessions:**
- [ ] The pace bar drains smoothly under the answer box and does not push the layout around.
- [ ] After a miss, the "Try …" line is readable above the keypad.

**Account:**
- [ ] The phone offers to save the new password, and fills it in at log-in.
- [ ] A game played on the phone appears on another device, and the other way round.
- [ ] A game played in Airplane mode appears on the other device after reconnecting.

**Interruptions:**
- [ ] Mid-game, switch apps for 10 s and return: the game shows Paused, the timer did not run, and a tap resumes with the keyboard.
- [ ] Mid-game, swipe the app away. Relaunch: the "Recovered answers" toast appears, and History shows an interrupted session.

**Persistence and backup:**
- [ ] Restart the phone: history and settings are still there.
- [ ] Export JSON → Save to Files. Then Reset app, and Restore (replace) from that file: the data is back.

**Updates:**
- [ ] Deploy a new version and reopen the app online: "Update ready" appears outside games, and tapping it reloads into the new version.

**Display:**
- [ ] Light theme and Dark theme are both readable; charts show a tooltip when tapped.
