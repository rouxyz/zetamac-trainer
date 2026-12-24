# Testing

## Automated: run on every change

`npm run check` runs the type check, the unit tests, the build and the end-to-end tests.

**Unit tests: `tests/`, Vitest, 80 tests.**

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
| `reminder.test.ts` | **Scrolling reminder:** local dates, what counts as drilled today, the exact link sent to Shortcuts, and the optional call request. |
| `data.test.ts` | **IndexedDB** (fake-indexeddb): atomic, idempotent saves; deleting one session; reset statistics vs reset all. |
| | **Backup.** Export→import round trip; malformed, newer-version, tampered and orphaned files are rejected; skill tags are recomputed. |

**End-to-end tests: `e2e/`, Playwright, Chromium with iPhone 15 Pro emulation.** They cover:
- a quick-start game: the input is focused, answers auto-advance, it saves, appears in History and survives a reload;
- wrong-answer highlight and reveal;
- a custom 5-second countdown ending the game;
- the ± key for negative answers, which also keeps focus;
- **offline:** the service worker takes control, then a reload and a full game while offline;
- the adaptive flow: calibration, the override to an untimed accuracy session, and the report;
- export → reset → import (replace) restoring the data;
- every tab rendering without errors;
- the Progress page, and the forecast moving with the planned days per week;
- a coach session: pace bar, first step after a miss, the miss coming back, and the report;
- standard games showing none of that help;
- the scrolling reminder: off by default, offered once after the day's drill, and gone once used.

**Not covered by automation:** real WebKit and iOS behaviour. That means the system keyboard, Home Screen install, iOS storage policy and suspension. Use the checklist below.

## Manual checklist: real iPhone, Safari and Home Screen

Record the date, iOS version and result for each item.

**Install and offline:**
- [ ] Safari → Share → Add to Home Screen. The icon and name are right, and the app opens full-screen with a black status bar.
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

**Scrolling reminder** (cannot be automated: it needs the Shortcuts app):
- [ ] From the Home Screen app, "Send a test" opens Shortcuts, runs **Zetadrill Done** and creates `zetadrill.txt`.
- [ ] Opening TikTok or X then shows the notification and starts a 10-minute timer.
- [ ] Optional, with the /call-me app: opening TikTok rings the phone.
- [ ] After a drill, "Switch off today's alarm" runs the shortcut, and opening TikTok does nothing until the next day.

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
