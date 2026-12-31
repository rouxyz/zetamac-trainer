# Zetadrill (beta)

A mental arithmetic trainer inspired by Zetamac. Play it at **https://rouxyz.github.io/zetamac-trainer/**.

> **This is a public beta.** Things may change or go wrong, so export a backup now and then (Settings → Your data). Found a problem or have an idea? [Open an issue](https://github.com/rouxyz/zetamac-trainer/issues).

- **Zetamac's game, unchanged.** Normal mode is (2–100) ± (2–100) and (2–12) × or ÷ (2–100), for 120 seconds. The next question appears as soon as you type the right answer.
- **An adaptive coach** that tracks every answer. It learns your pace on every kind of problem, forecasts your score, sets a weekly goal, and builds sessions around the problems worth the most points to you.
- **Offline, local-first PWA** for iPhone. It needs no account and uses no AI service. An optional account keeps your progress the same on every device.

| Document | Contents |
|---|---|
| [RESEARCH.md](RESEARCH.md) | The evidence behind the training design (Crossref-checked citations), iOS PWA research, stack choice |
| [ARCHITECTURE.md](ARCHITECTURE.md) | Code layout, data model, timing, iOS input, themes and pictures, offline and updates |
| [ADAPTIVE_ENGINE.md](ADAPTIVE_ENGINE.md) | Exactly how skills are measured and sessions are chosen |
| [docs/TESTING.md](docs/TESTING.md) | Automated tests, and the manual iPhone checklist |

## Features

**Play:**
- Presets: Normal, Easy, Hard, Times tables, Add & subtract, With negatives.
- Full custom ranges and operations.
- Durations of 30, 60, 120 or 180 s, or any custom length.
- New here: a 30-second game is offered first, next to the full one, until you have finished a longer game.

**Progress:**
- Where you are now, where your practice should have put you, and where you are heading, on one chart.
- A goal each week, and likely dates for your next scores.
- How many points each problem type would add to your score.

**Modes:**
- **Coach:** the recommended next session, with its reasons. Usually a **Score builder**, sometimes **Method** work without a clock, or a plain **Checkpoint** game.
- In coach sessions a pace bar follows your speed, and a miss shows the first step of a quicker method. A few questions later you get a **different question of the same type**, so that you practise working it out and not remembering the answer. The × and ÷ problems you missed come back on later days, up to five a game.
- **Typos do not count as something to practise,** if you put them right at once. They still cost you the time they took.
- **Focus:** any operation or skill.
- **Speed**, **Accuracy** (untimed) and **Mixed**.
- **Benchmark:** fixed rules, comparable over time.

**Analytics:**
- Overview, scores (best, daily, 7-day, 30-day and all-time averages, distribution, progression).
- Response times: median, mean, percentiles, distribution, by operation, by difficulty, weekly trend, accuracy vs speed.
- Strengths and weaknesses: slow vs inaccurate, improving, stagnating, deteriorated.
- Weekly and monthly reports.

**History:** every game (one you paused and then finished counts like any other), question by question, with errors-only filter, comparison of two games, the recommendation used, and deletion.

**Themes and your own pictures** (Settings → Appearance):
- **Classic**, in dark or light, is how the app starts and how it always looked.
- Five more themes, each after a thing people have done sums on: **Squared paper**, **Adding machine**, **Soroban**, **Scoreboard** and **Carbon copy**. Each has its own colours, lettering and buttons, and its own way of showing your last score on Home.
- The play screen stays Classic in every theme, unless you choose **Match the theme**. Then its colours and lettering change, and nothing on it moves.
- A picture of your own behind Home, or behind every page, and another one behind the play screen. Each has its own opacity.
- All of this belongs to the device: a phone and a laptop with the same account can look different.

**Account (optional):** a username and password. Log in on another device and your games, progress and settings are there. Games sync by themselves after each one, and playing offline still works. There is no password reset: the server never has the password, so it cannot change it for you.

**Data:** JSON export/import (merge or replace) with validation, reset statistics, reset app.

## Add to the Home Screen

On a phone, once you have played a game, the app brings up a short guide with the steps for the browser you are in. Settings → Add to Home Screen always has it too.

- **Android:** tap **⋮** → **Add to Home screen** → **Install** in Chrome. When the browser allows it, the guide has a button that does it in one tap.
- **Inside another app** (X, Instagram, TikTok and so on) the guide explains how to open the page in the real browser first. That browser starts empty: to bring your games, make an account and log in there.

### iPhone

1. Open the site in **Safari** (once it is deployed: see below).
2. Tap **•••** by the address bar, then **Share** (on older versions, **Share** is already there) → **Add to Home Screen** → **Add**. Leave **Open as Web App** on.
3. Open **Zetadrill** from the Home Screen. It runs full-screen and works offline from then on.

Good to know:
- **Separate data.** iOS keeps the Home Screen app's data separate from Safari's. Games played in a Safari tab do not appear in the installed app. To move them, make an account in the browser and log in to it in the app, or use Settings → Export JSON in one and Import in the other.

## Offline behaviour and limits

After the first visit, everything is stored on the device and works with no connection: the app, gameplay, adaptive training, analytics, history and settings.

| Limitation | What it means |
|---|---|
| **First visit** | Must be online. |
| **Updates** | Downloaded the next time the app is opened online. You apply them with one tap, never mid-game. |
| **No background sync** | iOS does not support background sync for web apps. With an account, syncing happens while the app is open. |
| **Storage clean-up** | iOS can clear a website's storage when the phone is short of space, and Safari deletes the data of a site not used for 7 days of browsing. The app requests persistent storage, and Home Screen apps are exempt from the 7-day rule. **Export a backup now and then** anyway. |
| **Reinstalling** | Removing the app from the Home Screen deletes its data. |

## Backup and restore

- **Export:** Settings → **Export JSON**. On iPhone this opens the share sheet, where you choose **Save to Files**. The file holds every session, every question and your settings, but not your own pictures.
- **Import (merge):** adds sessions from a backup. Sessions already present are kept once.
- **Restore (replace):** replaces all data with the backup.
- **What is checked before any change:** the format and version, every arithmetic answer, the session references and field types. A bad file changes nothing. Skill tags are recomputed rather than trusted from the file.

## Local development

Needs Node 20 or later.

```bash
npm install
npm run dev          # http://localhost:5173 (no service worker in dev)
npm test             # unit tests (Vitest)
npm run server       # account server on this computer, http://localhost:8799 (data in memory)
npm run typecheck
npm run build        # → dist/
npm run preview      # serve dist/ at http://localhost:4173 (service worker active)
npx playwright install chromium webkit   # once, for end-to-end tests
npm run test:e2e     # builds, serves, runs Playwright (iPhone 15 Pro emulation, both browsers)
npm run check        # everything above
npm run forecast -- backup.json     # how close the forecasts were to your own games (docs/TESTING.md)
```

To test on a phone on the same network, run `npm run build && npx vite preview --host`. Then open `http://<computer-ip>:4173`. Service workers need HTTPS except on localhost, so test offline mode on a deployed HTTPS URL.

## Deployment

`npm run build` produces static files in `dist/`. Any static HTTPS host works, and none needs server configuration: routing uses the URL hash, and every path is relative.

- **Netlify:** build command `npm run build`, publish directory `dist`. Or drag `dist/` onto app.netlify.com/drop.
- **Cloudflare Pages:** framework "None", build `npm run build`, output `dist`.
- **GitHub Pages:** already set up in `.github/workflows/deploy.yml`. Every push to `main` runs the unit tests, builds, and publishes to `https://rouxyz.github.io/zetamac-trainer/`. One-time setup: the repository must be public (or on a paid plan), and **Settings → Pages → Source** must be set to **GitHub Actions**.

### Account server

Accounts need the small server in `server/`, which runs on Cloudflare's free plan (Workers and D1). Without it the app simply has no Account section.

1. In `server/`, run `npx wrangler d1 create zetadrill` and put the id it prints in `wrangler.toml`.
2. Set `ORIGINS` in `wrangler.toml` to the site's address, then run `npx wrangler deploy`. The tables are created on first use.
3. Put the address it prints in `.env.production` as `VITE_ACCOUNTS_URL=https://…` and rebuild the app. `npm run dev` uses the local server instead.

`MAX_USERS` caps the number of accounts, and each account and address can only send so much a day, so strangers cannot easily use up the free plan. For the same reason, shared data stops growing at half of the free database, and counting stops at 4,000 devices a day (see the limits at the top of `server/accounts.ts`).

After deploying, open the URL on your iPhone in Safari and follow the installation steps above.

## Privacy

Your games stay on your device unless you make an account or choose to share them. The app also counts how many people use it, without knowing who they are.

- **Your own pictures** stay on the device. They are never uploaded, synced, shared or put in a backup file. The app keeps a smaller copy, without the place and time a photo was taken. **Remove**, **Reset app** and **Log out and clear this device** delete it, and so does someone else logging in and replacing your games.
- **Without an account or sharing,** nothing about your games is sent anywhere: performance data stays in on-device IndexedDB until you export it. The only requests are update checks for the app's own files, and the count below.
- **Counting players** shows how many people use Zetadrill now, today, this week and this month. While the app is on screen it tells its server so every few minutes, and once more when you leave, with two things: a random number that changes every day, and how many days ago you last opened the app (or that you are new). The number is deleted within two days, and only totals per day are kept. Nothing connects one day to the next, or either to a username or a game. Everyone is counted unless they tap "Leave me out" at the bottom of Settings.
- **With an account,** games and settings are encrypted on the device before they are uploaded, with a key that comes from your password. The server cannot read them, and it never receives the password. It does store the username, the day the account was made, the day each device logged in (for as long as it stays logged in, at most a year), how many games there are, their size, and the order they arrived in. For accounts and log-ins from version 1.7.2 or before, it has the exact time instead of the day. Network addresses are used only to limit how much one address can do (signing up, logging in, sending games, sharing, or being counted as a new player), as a scrambled value that changes daily and is a different one for accounts, for sharing and for the count.
- **Deleting an account** removes all of it from the server at once. Cloudflare, which hosts the server, keeps recovery copies of the database for up to 7 days.
- **Sharing is optional and off by default.** The app asks once after your first couple of games, and once more a week later if you close the question without answering. Its purpose is to find out which kinds of practice make people faster, and to give new players better forecasts and difficulty. Settings → Help improve Zetadrill shows exactly what each level would send before anything is sent:
  - **Averages:** practice days, how the projected score changed with practice, and the number of answers, average time and accuracy per problem type, all rounded.
  - **Everything:** the averages, plus each game: every question, what was typed, the time taken (to a hundredth of a second), the kind of session, and how far apart sessions were. Numbers of six digits or more typed as an answer are left out, in case something private was typed by mistake.
- **What sharing never includes:** your username, real dates or times, or anything about your device. Days are shifted by a secret number. It is sent at most once a day without any log-in, under a random code that the server keeps only in scrambled form, together with the month it last arrived.
- **What that means:** nothing stored connects shared data to a username. It is still one row per person rather than a total, so while few people use the app, whoever runs the server could guess whose is whose from things like the number of games.
- **Changing your mind:** choosing "Off", or going from "Everything" to "Averages", deletes what was shared, and no device can send it again under the same code. Games you delete are deleted from what was shared too, the next time the app shares. Shared data not refreshed for two years is deleted.
- **Under 13?** Ask a parent before sharing anything.

## Fonts

The themes use Klee One, M PLUS Rounded 1c, Zen Antique, Big Shoulders Display, Barlow Semi Condensed and Courier Prime, all under the SIL Open Font License 1.1. They come with the app, so nothing is fetched from a font service. Copyright notices and the licence are in [src/ui/fonts/LICENSE.txt](src/ui/fonts/LICENSE.txt).

## Relationship to Zetamac

This is an independent project inspired by Zetamac's arithmetic game and not affiliated with it.
