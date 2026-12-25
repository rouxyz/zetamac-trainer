# A first visit, before and after

Someone taps a link in TikTok, on a phone, with about 30 seconds of patience. These are the screens they got (`before/`, commit 1853990) and get now (`after/`). File names match, so each `before/X` pairs with `after/X`.

## Friction, worst first

| # | What got in the way | What changed | See |
|---|---|---|---|
| 1 | A panel about the Home Screen (or, in another app, about leaving for the real browser) came up 0.9 s after arriving, over the Start button. A tap meant for Start only closed it. | Panels wait until a game has been played. | `02`, `05` |
| 2 | The only game on offer lasted two minutes. Leaving after 30 seconds gave a score "marked as interrupted" that was left out of everything. | "Play for 30 seconds" comes first, with the full game under it. It is the same game with a shorter clock, and it finishes. | `01`, `04` |
| 3 | Inside another app the results said "Saved.", but that app may not keep the games, and the real browser starts empty. | The results say so and link to the steps. The steps say that an account brings the games along. | `iphone-tiktok-04`, `android-tiktok-04` |
| 4 | The first results had no reason to go on: "Fewer than 3 earlier games to compare with", "0 of the 13 main skill categories". | The score to beat, one or two problems from that game with a quicker first step, and how far off the coach is. | `04`, `06` |
| 5 | Home never said what the app is. It showed four empty statistics and a "Calibration game" that "the engine will judge". | One question, one line on how to play, two buttons, and what comes after a few games. | `01` |
| 6 | The next day looked the same as the first. After one unfinished game it still showed dashes. | The score to beat, and problems from last time. | `08`, `09` |
| 7 | Someone stuck on the first question (`168 ÷ 12` here) got a page of zeros. | "Try smaller numbers", which starts a 30-second Easy game. | not pictured |
| 8 | The question about sharing came up straight after the second game, on the same visit as the guide. | One panel a visit. | `07` |
| 9 | A browser that blocks storage showed only "Something went wrong". | It says that games are not kept there, and can be played in. | not pictured |

From the first full game on, home has the plain Start button again. From about 120 answers on, both screens are exactly as they were.

## Getting to the first question

| | Before | After |
|---|---|---|
| Taps, for someone who looks at the page for 2 s first | 2 | 1 |
| Seconds, for the same person | 6.8 to 7.1 | 3.3 to 3.5 |
| Taps and seconds, for someone who taps after 0.5 s | 1 tap, 1.7 to 1.8 s | 1 tap, 1.7 to 1.8 s |
| Playing time until there is a finished score | 120 s | 30 s |

Measured with a script, as the middle of three runs on each of the four phones, on an emulated slow 4G connection (1.6 Mbit/s, 150 ms) and a processor slowed four times. The page is ready about 1.1 s after the tap on the link, before and after. The times for looking are assumptions, not measurements of people: 2 s on the page, 3 s to read a panel and 0.5 s to move on. Someone who does not read the panel loses less time.

## The pictures

| Name | Moment |
|---|---|
| `01-arrive`, `02-three-seconds-later` | Arriving |
| `03-first-question` | The first question, in the space left above the number pad (an estimate) |
| `04-after-30-seconds` | After 30 seconds of play. Before, that means closing the game. `-whole` is the full length of the page. |
| `05-home-after-first-game` | Back on the home page |
| `06-after-full-game` | Results of a full game played next, full length |
| `07-home-after-second-game` | Back on the home page again |
| `08-next-day` | The next day |
| `09-next-day-after-one-game` | The next day, for someone who left straight from the first results |

Four phones: `iphone-safari` (393 × 659), `iphone-tiktok` (375 × 560, a small iPhone less the app's own bars), `android-chrome` (412 × 839) and `android-tiktok` (360 × 600). `-light` is the light theme. The answers come from the same simulated beginner with the same questions, so the scores differ by one here and there only because of when the clock ran out.

These are Chromium with a phone's screen size and user agent. They do not show how the real number pad, TikTok's own bars and menu, or its storage behave. `docs/TESTING.md` lists what to check on a real phone.
