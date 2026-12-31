# Testing

## Automated: run on every change

`npm run check` runs the type check, the unit tests, the build and the end-to-end tests.

To test two copies of the repository at once, give each its own ports: `APP_PORT=4183 ACCOUNTS_PORT=8809 npm run check`. A run with its own ports never reuses a server that is already running.

**Unit tests: `tests/`, Vitest, 264 tests.**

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
| | **Pace model** finds what costs this user time; the projected score is right even from sessions that were nothing like a Normal game, and the harder problems of a coach session do not lower it. |
| | **Trajectory.** Forecast direction and widening, ahead and behind, a weekly goal that cannot move mid-week, and sparse or massed history. |
| | **Problem book** scheduling, × and ÷ only. **Coach:** picks the costliest types, asks for checkpoints, switches to method work only for good reasons, and does not get stuck on accuracy work or take the clock away because of typos. |
| | **Coach sessions.** Normal-range questions only, a different problem of the same type after a miss and none after a typo, nothing asked twice in a session or a day, at most five problems from the book, a pace target that settles near two in three, worked steps that fade. |
| `typo.test.ts` | **Typos against mistakes:** every pair of keys, swapped digits, how fast is fast enough, and what is never a typo. |
| `learner.test.ts` | **Whole programme** on a simulated learner (`tests/learner.ts`): the coach is never much worse than plain Normal games, the projection tracks the learner's true level, and forecasts catch most learners. It says nothing about how fast a real person improves. |
| `programme.test.ts` | **The simulator behind `npm run simulate`:** its true score matches the Normal games it plays, it plans exactly what the app's coach would, every way of practising gets the same time, and a result is called only by the rules fixed in advance. Whether the coach helps is not tested, because that depends on assumptions. |
| `forecast.test.ts` | **`npm run forecast`:** a forecast never uses anything from after its moment, the averages and ranges are right, and nothing is concluded from too few games or days. |
| `server.test.ts` | **Account server** over SQLite: unique names, right and wrong passwords, one try per captcha, guessing limits (also for one IPv6 connection with many addresses), what one account or address can use of the free plan, deletions that go through when nothing else does, counters that tie nothing shared to a log-in, password change, deletion without a trace, separate accounts, paging, malformed uploads, other sites. |
| | **Counting players:** once a day each even if an answer is lost, daily, weekly and monthly numbers that match the truth over 75 simulated days, no trace of a device after two days, whatever its clock says and even if nobody opens the app, and limits. |
| `share.test.ts` | **Sharing:** averages and whole games contain only the documented fields, every kind of game the app can make is accepted by the server unchanged, and a backup file cannot switch sharing on. |
| `firstGames.test.ts` | **First games:** when the short game is offered, when the usual screens take over, how a score is compared, and which problems are picked for a second look. |
| `install.test.ts` | The **Home Screen guide** picks the right steps for 17 kinds of browser. |
| `sync.test.ts` | **Encryption** and **syncing** between simulated devices and the real server code, including lost storage, lost answers, crashes, games from a newer version of the app, very long games, a first upload over the day's limit, a game imported at every single moment of a sync, and hundreds of random steps. |
| `account.test.ts` | **A whole device** (`tests/device.ts`: the app's own storage, settings, account and sharing code against the real server code) when things go wrong half way: the app closed at a bad moment, lost answers, two tabs, offline, clocks that disagree, updating from version 1.7.2. |
| `parts.test.ts` | **A second window during a game,** with an account: the part it recovers makes way for the whole game on every device, whenever a sync happens, and leaves nothing behind. |
| `data.test.ts` | **IndexedDB** (fake-indexeddb): atomic, idempotent saves, also after the browser has closed the database; deleting one session; reset statistics vs reset all. |
| | **Backup.** Export→import round trip; malformed, newer-version, tampered and orphaned files are rejected, and so are plans or game settings the app could not open; skill tags are recomputed. |
| `played.test.ts` | **Paused games** that were played to the end count, also those that versions up to 1.9.0 marked as interrupted, on every device and from a backup; games that ended early do not. |
| `looks.test.ts` | **How the app looks stays on the device:** changing it sends nothing and does not make these settings the newest, another device's do not replace it, and an unknown theme becomes Classic. |
| | **Own pictures** are never in a backup file, a file cannot bring one, and clearing the device or resetting the app deletes them. |
| | **Showing a score.** The soroban's beads, read back from the drawing, give every number from 0 to 999; every theme tells screen readers the same sentence, also before the first game. |

**End-to-end tests: `e2e/`, Playwright, in Chromium and in WebKit (Safari's engine), both with iPhone 15 Pro emulation.** Every test runs in both; `npx playwright test --project=webkit` runs one of them. Both need installing once: `npx playwright install chromium webkit`. They cover:
- a quick-start game: the input is focused, answers auto-advance, it saves, appears in History and survives a reload;
- wrong-answer highlight, and that a game never shows the answer;
- a custom 5-second countdown ending the game, also when a key is pressed at the very moment time runs out;
- keys pressed while paused not being left behind in the answer box;
- the ± key for negative answers, which also keeps focus;
- **offline:** the service worker takes control, then a reload and a full game while offline;
- the adaptive flow: calibration, the override to an untimed accuracy session, and the report;
- export → reset → import (replace) restoring the data;
- every tab rendering without errors;
- the Progress page, and the forecast moving with the planned days per week; months of games staying readable in the charts;
- deleting a game from History: asked first by the app itself, so also where the browser's own pop-ups are blocked, and nothing goes on Cancel, Escape or the back button;
- accounts, with two browsers as two devices: sign-up checks, log-in, games and deletions crossing over, a game played on after a second window recovered part of it, password change, log-out and account deletion;
- a coach session: pace bar, first step after a miss, another problem of that type and never the same one, also when the session is played again, and the report;
- standard games showing none of that help;
- sharing: nothing sent while off, the exact content shown, no log-in, ids or dates attached, once a day, deleted when choosing less, and switching off on one device reaches another that was offline;
- being asked about sharing: only after the second game, never over a game or its results, not on the same visit as the Home Screen guide, final once answered, and nothing sent before that;
- counting players: exactly what is sent, a new number each day, leaving and coming back as the same visitor, and "Leave me out" stopping it;
- the Home Screen guide: when it comes up and when it does not, the Android one-tap button, and opening the page inside another app;
- the first visit (`first-visit.spec.ts`): one tap to a 30-second game with nothing in the way, the first results, the next day, being offered smaller numbers, a first game that was cut short or opened in a second window, a short screen inside another app, and a browser that blocks storage.

`e2e/ios.spec.ts` brings about what tends to go wrong on an iPhone, and runs in both browsers too:
- **updates:** a new version is offered and loads with one tap, also when a second one arrives first; never on a first visit, never over a game;
- **interruptions:** putting the app away pauses the game and one tap carries on; a game paused and then finished counts like any other, one given up does not; answers survive leaving for another site and the page being killed without warning, also with a game in each of two tabs; a game is saved although the connection to the storage was cut; a new day is noticed without a restart;
- **keyboard:** every way into a game focuses the answer box inside the tap itself; the game fits above the keyboard, also with the phone on its side; the ± key works by touch;
- **older or restricted Safari:** the functions Safari 15.0 lacks are taken away, and all storage is blocked;
- **export** through the share sheet.

`e2e/looks.spec.ts` covers the themes and people's own pictures:
- **themes:** one tap applies one, and after a reload it is there before the app's script runs, so Classic never flashes; every page works in every theme and fits the phone; the progress chart goes week by week after months of games, as in Classic; all fonts load with the server gone;
- **play screen:** it stays Classic, dark or light, until "Match the theme" is chosen, and matching moves and resizes nothing, upright or on its side;
- **pictures:** one for Home and one for the play screen, each following its own slider while it moves, and kept; on Home only unless every page is chosen; "Use the Home picture"; removing one; a file that is no picture; a large photo made smaller; a game played over a picture; "Reset app"; and a browser that stores nothing.

**Not covered by automation:** iOS itself. The WebKit here is Safari's engine built for Linux (or your computer), so there is no system keyboard, Home Screen install, iOS storage policy or suspension. Use the checklist below.

**Where the WebKit in Playwright gets in the way of a test:** while `context.setOffline(true)` is on, it refuses to load pages and modules even when the service worker has them. To test offline loading, stop a server for real (`e2e/serve.ts`).

## Manual checklist: real iPhone

Most important first. Do 1 to 9 in the Home Screen app, and 1 to 4 in a Safari tab as well. Record the date, iPhone model, iOS version and result for each.

**Could make it unplayable, or lose games:**

- [ ] **1. The keyboard opens by itself.** On a first visit tap "Play for 30 seconds", later Start on Home. The number pad opens at once with the cursor in the Answer box, without a second tap. Do the same with Play again on the results, and with Train → Start session.
- [ ] **2. Leaving and coming back.** Answer five questions, note the time, switch to another app for 10 seconds, and return. It says Paused and the time has not moved. One tap brings back the game *and the keyboard*, and the next answer counts. Repeat with the phone locked for a minute instead.
- [ ] **3. Getting the keyboard back.** During a game, close the keyboard with the key above it. Tap an empty part of the screen: the keyboard opens again and stays open.
- [ ] **4. Swiping the app away.** Play for about 20 seconds, open the app switcher and swipe the app away at once. Relaunch: "Recovered answers from an unfinished game" appears, and History has the game marked "interrupted" with all the answers except, at most, one given in the last second.
  Also in a Safari tab opened from a link on another site: go back to that site after a few answers, then open Zetadrill again. The game is either still there, paused, or recovered in the same way.
- [ ] **5. Storage after a long time in the background.** Play a game. Without closing the app, use the camera and a few large apps for 10 minutes. Return and play another. The results say "Saved", and History has both games.
- [ ] **6. Offline.** Open the Home Screen app once while online. Turn on Airplane mode, swipe the app away and open it again: it opens normally, a game is saved, and Stats opens.
- [ ] **7. Updates.** After the next release, open the app while online. "Update ready" appears within a few seconds, never over a game. Tap it: the page reloads, and Settings → About shows the new version. For the release after that, leave the app in the background overnight and bring it back instead: the button appears then too.
- [ ] **8. Data stays.** Restart the phone: history and settings are still there. Settings → Your data: note whether it says "persistent". Leave the app alone for more than a week while using Safari as usual, then open it: everything is still there. (In a Safari *tab*, iOS is expected to have deleted it.)
- [ ] **9. Backup.** Settings → Export JSON → Save to Files. Then Reset app, and Restore (replace) from that file: the data is back.

**Layout and feel:**

- [ ] **10. Position after the keyboard closes.** Play five short games in a row. After each, the tab bar sits at the very bottom with no gap, and nothing is shifted up or down.
- [ ] **11. Game screen.** Time, Score, problem and Answer box are centred above the number pad. The page never scrolls or bounces, and there is no lag between questions over a full game. A stopwatch agrees with the 120 seconds, also in Low Power Mode.
- [ ] **12. On its side.** Turn the phone during a game: the time, problem and Answer box are all visible above the keyboard, and nothing is under the notch.
- [ ] **13. Negative answers.** Preset "With negatives": the ± key toggles the sign once per tap, and the keyboard stays open.
- [ ] **14. Coach session.** The pace bar drains smoothly and moves nothing. After a miss, the "Try …" line is readable above the keyboard.

**Home Screen, account and display:**

- [ ] **15. Adding it to the Home Screen.** In a fresh Safari tab, play a game and tap Done: the guide comes up, and its button names match what Safari shows. Follow it: the icon and name are right, and the app opens full-screen with a black status bar.
- [ ] **16. Account.** The phone offers to save the new password, and fills it in at log-in. A game played on the phone appears on another device and the other way round, also one played in Airplane mode, after reconnecting.
- [ ] **17. An older iPhone,** if you can borrow one on iOS 15 or 16: the app opens, and a game can be played and saved.
- [ ] **18. Themes.** Light and Dark are both readable, and so is each of the other themes, in bright daylight too. Hold a finger on a chart: it shows the value while you hold.
- [ ] **19. Bars around the app.** Choose a theme, then close and reopen the app. In Safari the bars take the colour of the theme, and turn black or white during a game that stays Classic. In the Home Screen app the status bar is black in every theme: the clock is readable, and there is no white flash at the start.
- [ ] **20. A photo from the library.** Settings → Appearance → Choose a picture → Photo Library. Take one straight from the camera, which is a HEIC file, one held upright and one on its side: each appears within a few seconds and the right way up. Do the same with a HEIC file from Files. If it cannot be used, a message says so. Close and reopen the app: the pictures are still there.
- [ ] **21. A game over a picture.** Set one for the play screen at 100%. The time, problem and answer are still readable. The picture does not jump or change size when the keyboard opens and closes, there is no gap between the two, and typing does not lag.

**First visit from another app** (send yourself the link in TikTok, Instagram and X, on an iPhone and on Android):
- [ ] Both buttons that start a game are visible without scrolling, and one tap opens the number pad with the question and the answer box above it.
- [ ] A tap meant for the number pad as time runs out does not press "Play again".
- [ ] After the game, "Open Zetadrill in Safari/Chrome instead" is visible, the steps match that app's menu, and "Copy link" works.
- [ ] Close the app completely and open the link there again the next day: note whether the games are still there.
- [ ] Android: note what the back button does during a game and on the results.

## By hand: how good was the forecast?

Export a backup (Settings → Export JSON), then:

```bash
npm run forecast -- path/to/zetadrill-backup-2026-12-25.json    # --all lists every game
```

For every finished plain Normal 120 s game, checkpoints included, it works out what the app would have said from earlier answers only: "You now" just before the game, "Where you should be", and the forecast from 7 and 14 days before. Then it shows:
- the average error, whether scores came out above or below, and how often the ranges held;
- whether simply using the average of your last five plain games would have been closer.

Things to know:
- It runs on your computer and sends nothing. A backup holds everything typed in the app, so do not commit one; `.gitignore` covers the usual file name.
- It concludes nothing from fewer than 10 games over 5 different days (5 different weeks for the forecasts made ahead). Games on one day share the same form, so days count more than games.
- **Scores about a point below "You now" are normal.** Simulated people who play only plain games show the same, partly because the answer cut off by the bell scores nothing. A larger gap before checkpoints is only a hint that training sessions flatter you.
- The forecasts made ahead assume every planned day was practised, at today's setting for days a week. "Too high" can simply mean less practice; "Where you should be" uses the practice you did.
- Days are counted in the time zone of the computer you run it on.
- `npm run forecast -- --made-up 20` does the same on simulated learners.

## By hand: does the coach help?

**The forecast check cannot answer this.** It has no plain play to compare with: a perfect forecast would only show that the app predicts well.

**Simulation cannot either.** `npm run simulate` compares the coach with plain Normal games on made-up learners in about a minute, and `--full` and `--later` rerun what is behind `ADAPTIVE_ENGINE.md` §6.5. It shows which assumptions the answer hangs on. The options are at the top of `scripts/compare-coach.ts`.

**What would answer it** is a fair trial with real people practising both ways for the same time, scored only by plain Normal games:
- *One person:* alternate weeks of coach sessions and of plain games, with about five plain games on separate days around each switch. This can only catch something large. One game varies by about 5 points, so even a year of it would miss a difference below 3 or 4 points a week.
- *Many people:* put them in two groups by chance. In the simulation, four-week gains differ between people by about 14 points, so showing a 1-point difference would take roughly 3,000 people in each group, and a 3-point difference roughly 350.

Neither is built into the app.
