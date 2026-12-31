# Adaptive engine

**In short.** The app learns how long *you* take on *any* Normal problem (§5.1). From that it works out:

- what every session was worth as a Normal score, so training counts and not only full games (§5.2);
- a learning curve: where you should be, where you are heading, and a goal for each week (§5.3–5.4);
- which problem types would add the most points, and which exact problems to bring back (§6).

Sections 2–4 describe the older skill profile, which still drives the skill table and the sessions you pick by hand.

The engine is deterministic and runs on the device. It uses no AI service and makes no network calls. Its code lives in `src/engine/`. Its tests are `tests/engine.test.ts` (skill profile), `tests/coach.test.ts` (pace, forecast, coach) and `tests/learner.test.ts` (whole programme on a simulated learner). The evidence behind each choice is in `RESEARCH.md`, with section references such as A8 below. Thresholds marked **(tunable)** are design choices, not research findings.

## 1. What gets recorded

Every question shown and attempted is stored as a `QuestionRecord` (`src/core/types.ts`). It holds:

- the operands, the correct answer, every wrong entry, and the final answer;
- whether the question was right first time;
- the response time and the time to the first keystroke;
- a `reliable` flag;
- the skill tags, the heuristic difficulty, the mode and the session id;
- the wall-clock time it was shown.

**Response time** runs from the frame the question was painted to the keystroke that completed the correct answer. It uses `performance.now()`, a monotonic clock, and paused time is excluded. A timing is **unreliable** if:

- the app was backgrounded while the question was on screen;
- it is over 30 s;
- the question was never solved.

Unreliable timings still count towards accuracy, but never towards time statistics (A9).

An answer counts as **right first time** if no wrong value was entered. A wrong value is detected when the typed digits reach the answer's length without matching. Typing more digits after a mistake is not counted as a second error. Right digits with the wrong sign wait for the ± key instead of being flagged.

## 2. Skills and item difficulty

`src/core/skills.ts` tags every question with one **main category** plus **pattern tags**.

| Operation | Main categories | Pattern tags |
|---|---|---|
| Addition | no carry · 1 carry · 2+ carries | 3-digit operand · round number |
| Subtraction | no borrow · 1 borrow · 2+ borrows · negative result | 3-digit operand · round number |
| Multiplication | facts (both ≤ 12) · ≤ 12 × larger · both ≥ 13 | ×2 … ×12 (times-table family) · ×9 or ×11 |
| Division | facts (quotient ≤ 12) · quotient > 12 · divisor ≥ 13 | ÷2 … ÷12 |

That gives 13 main categories and 27 pattern tags. To add a category, add a classifier rule and a generator in `src/core/generate.ts`. A test checks that every skill can be generated and classifies back to itself.

**Item difficulty** is a fixed heuristic. It encodes the problem-size effect (log of operand size) and the cost of each carry or borrow (A1, A2). Division and subtraction get an offset over their inverses, and ×10 or ÷10 get a discount. Ratings absorb per-skill offsets, so only the *ordering within a skill* has to be right. A unit test checks the main orderings.

## 3. Ratings, statistics and status

`src/engine/profile.ts` rebuilds the whole profile by **replaying the stored history in time order**. Nothing derived is persisted, so deleting a session or importing a backup can never leave the profile stale. Replaying about 2,000 answers takes a few milliseconds.

### 3.1 Ability rating per skill (Elo with speed–accuracy scoring)

Each skill has a rating θ. After every answer, all of the question's skills update:

```
S = ±(1 − rt / 8 s), clamped to [-1, 1]   (+ if right first time, − if wrong; slow → 0)
E = coth(θ − β) − 1/(θ − β)               (expected score; Langevin function)
θ ← θ + K(n) · w · (S − E)
K(n) = max(0.15, 1.2 / (1 + 0.06 n))       (fast early, stable later)
w = 0.5 for sessions flagged for fatigue, else 1
```

**Where this comes from:**
- The score and expected-score functions are the "high speed, high stakes" rule of Maris & van der Maas (2012), as used in Math Garden (Klinkenberg et al., 2011).
- The decreasing K follows Pelánek (2016).

A new skill starts from the user's **general rating**, not zero, so a first answer is not treated as surprising. The 8-second deadline is **(tunable)**.

### 3.2 Robust descriptive statistics

These use each skill's last **60** answers (the "window") (A9):

- **Accuracy:** the share known at the first try, with a Wilson 95% interval. A typo put right at once counts as known (§3.7).
- **Median and quartiles** of reliable, first-try-correct response times.
- **Speed ratio:** how slow this skill is *for its difficulty*, relative to this user.
  1. A personal speed model is fitted: `log(rt) = a + b·difficulty`, by least squares on up to 3,000 recent answers.
  2. It is centred on the median residual.
  3. Each skill's median residual is normalised so the median main category = **1.00×**.

  So 1.4× means "40% slower than your typical skill for problems this hard". An easy-but-slow skill and a hard-but-normal skill are told apart.

### 3.3 Status

| Status | Rule **(tunable)** |
|---|---|
| Not enough data | fewer than 15 answers in total |
| Needs accuracy | window accuracy < 85%, **and** its 95% interval tops out below 90% |
| Accurate but slow | accuracy ≥ 85% and speed ratio ≥ 1.25× |
| Strong | ≥ 25 answers, accuracy ≥ 95%, speed ratio ≤ 1.05× |
| Developing | anything else |

"Slow" and "inaccurate" are deliberately separate. A skill is never assessed from fewer than 15 answers.

The interval condition matters. With about 40 skills on watch, some skill is always below 85% by luck. Before version 1.1 that alone triggered accuracy work, and the app kept recommending untimed accuracy sessions to a player with an ordinary slip rate.

### 3.4 Trend: telling a bad day from a real decline

The trend compares the last two sessions that had at least 5 answers in the skill against the up-to-80 answers before them. Times are compared against the pace model (§5.1), so a harder mix of problems does not look like a loss of speed.

- **Deteriorated:** *each* of the two sessions was worse on its own, by ≥ 10 accuracy points or ≥ 20% slower for its difficulty. One bad session can never trigger it.
- **Dip (fatigue?):** the same pattern, but both sessions were fatigue-flagged.
- **Improving:** ≥ 10% faster with accuracy not down more than 5 points, **or** accuracy up ≥ 8 points without being slower.
- **Stagnating:** at least 4 sessions and 60 answers, with less than 5% change in speed and less than 3 points in accuracy.
- **Steady / –:** otherwise, or when there is too little history.

### 3.5 Fatigue flag (heuristic H3)

Within one session of at least 24 answers, the last third is compared with the first third, using times adjusted for the exact problems (§5.1). Sessions get harder as they go on, so without that adjustment most of them would be flagged. The session is flagged if the last third is ≥ 30% slower, or ≥ 15% slower *and* 10 or more points less accurate. Flagged sessions count half in ratings and are named in the report. The flag is re-judged from the answers whenever history loads, so improvements to the rule apply to old sessions too.

### 3.6 Spaced review of mastered skills (A5, hypothesis H1)

A skill enters review when a session shows it at ≥ 90% accuracy and ≤ 1.15× speed (with ≥ 3 answers), after it already has 25+ answers at ≥ 95% window accuracy. Its first review is due 1 day later. A session after the due date that passes the same test doubles the interval, capped at 30 days. A failed review resets it to 1 day.

### 3.7 Typos (`typo.ts`, hypothesis H7)

Hitting the wrong key says nothing about what you know. So a wrong first try counts as a typo, and as known, if **all** of these hold:

- it was the only wrong entry;
- its last digit is a key that touches the right one on a phone's number pad (1 2 3, 4 5 6, 7 8 9, and 0 under the 8), or two neighbouring digits have changed places;
- the right answer was in within 0.95 s of the first key, plus 0.25 s for every digit after the first **(tunable)**.

Both signs are needed. A miscalculated digit is next to the right key by luck about three times in ten, and a small miscalculation is sometimes seen at once. A wrong digit further left is never called a typo: being one out there is usually a carry gone wrong. The rule still gets some wrong, so nothing drastic hangs on a single answer.

**Where it matters:** ratings and status, the accuracy that decides on method work (§6.2), follow-ups (§6.3) and the problem book (§6.4). **Where it does not:** the time a typo took is lost all the same, so scores, the pace model, the forecast and "where the points are" include it. History, Stats and the results show every wrong first try as one.

## 4. Sessions you pick by hand (`planner.ts`)

Speed, Accuracy, Retention, Mixed and Focus sessions are built from the skill profile. Each one mixes focus skills with near-mastery, review and Normal questions, except Focus, which is only the skill you chose. A pattern tag such as ×7 is targeted only when it is clearly worse than every main category of its operation.

For these sessions the sampler aims at an expected score. It takes the target from the session's start-to-end ramp, computes the target difficulty β\* = θ − E⁻¹(target), generates 14 questions in the skill and keeps the closest. Ratings update after each answer, so difficulty adapts within the session.

## 5. Where you are, and where you should be

### 5.1 Pace model (`pace.ts`)

```
log(time) = a + b·difficulty + Σ wᵢ·featureᵢ
```

The features describe the problem: operation, carries or borrows, size of the smaller number, digits to type, times-table family, whether the ones carry over, and so on. The weights are fitted to your answers by ridge regression, which holds them near zero until the data supports them. One more feature marks untimed sessions, so being unhurried is not mistaken for being slow.

**Sessions against the pace bar** take longer than the types of problem explain: they bring back the exact problems you are slow on, and hurrying costs slips. So the app learns your own gap between those sessions and Normal games. It compares them only on days when you played both, so getting faster over the weeks is not mistaken for it. It starts from no gap and moves as such days add up (an SD of 8% **(tunable)**). Your projected score and the points on offer (§6.1) judge those answers by what is usual for you there. A session that goes worse than that still lowers them.

On the history it was developed against, this explained about half of the variation in answer times. The one-line difficulty model explained about a sixth.

### 5.2 Projected Normal score

A Normal game is a known mix of 30 **problem types** (`core/buckets.ts`), each with an exact share. So the average time per question, and hence the score, follows from the pace model.

Any set of answers is then converted by comparing the time it took with the time the model expects for those same problems. Slips and slow answers count for the time they cost. **"You now"** uses recent answers, halving in weight every 200.

### 5.3 Learning curve (`trajectory.ts`)

```
time(x) = limit + (start − limit) · e^(−x/τ)
```

- **Shape.** Exponential, which individual learners follow better than a power law (A12).
- **x is effective practice days,** not calendar days or questions. A day with *n* answers is worth 1 − e^(−n/150): 150 answers give 0.63, 250 give 0.81, 1,000 give 1.0. Doing a week's practice in one day therefore counts as about one day. **(tunable)**
- **limit** lies between your own fastest possible average (your time on facts you already know) and no improvement at all.
- **τ** has a prior median of 20 practice days, with a wide spread of 4 to 100. **(tunable)**

A few days of data cannot settle the limit or τ. So the app keeps about 3,300 possible curves, weights each by how well it fits, and reports the spread. Early on, the forecast is mostly the prior; your data takes over as days accumulate, and the Progress page says so.

### 5.4 What is shown

| On the page | How it is computed |
|---|---|
| **Where you should be** | The curve fitted to data from **before this week**, read off at the practice you have actually done. It is a real prediction, not a line drawn through the answer. |
| **On track / ahead / behind** | Behind or ahead only if your form's 80% range excludes the prediction. |
| **"Every planned day would have put you nearer N"** | The same curve at the planned rhythm. This separates practising less than planned from improving more slowly than expected. |
| **This week's goal** | Set from data before Monday: the central forecast for a full week, rounded up, and at least one point up. About an even chance if the practice is done. It cannot move during the week. |
| **What comes next** | The next multiples of 5, with the middle 60% of dates. "Not on your current curve yet" means fewer than half of the curves ever get there. |
| **Shaded area** | The middle 90% of curves. In simulation it caught 84–100% of learners one to four weeks ahead, across learning speeds from very fast to almost none. |

## 6. The coach (`coach.ts`)

### 6.1 Where the points are (`leaks.ts`)

For each problem type the app compares your average time with the time on your better answers (35th percentile). The points on offer are what a Normal score would gain if that type always ran at your better pace. A type can be worth training because it is slow (12 × a bigger number) or because it is common (one-borrow subtraction is 11% of a game).

Priority = points on offer, then:

- × 2 for the narrow × and ÷ types, because gains are largely problem-specific (A1);
- reduced for every answer already given to that type today;
- raised slightly where there is little data.

### 6.2 Choosing the session

In order:

1. **Calibration.** Fewer than 120 answers, or fewer than 4 main categories measured.
2. **Checkpoint.** A plain Normal game with no help: after 300 training answers without one, or two days and 60 answers. Without these there is no evidence that training transfers.
3. **Method work.** Untimed, 24 questions, one problem type, with the first step worked out for the first three. Used when overall accuracy is clearly below 85%, typos aside, when a focus type is clearly below 85%, or when it is **stuck**: 60+ answers over 6+ days in three weeks with no gain. At most one session in four.
4. **Score builder.** The default: 120 seconds.
   - about half on the top type of each family (+, −, ×, ÷), shared by priority;
   - about one in eight, and at most five, from the problem book;
   - up to 8% on types with fewer than 12 answers;
   - the rest Normal questions.

### 6.3 Inside a coach session (`sampler.ts`)

- **Follow-ups.** After a miss, or an answer 1.6× slower than usual for that problem, a **different problem of the same type** comes 4 to 6 questions later: of a dozen drawn at random, the one that usually takes you closest to the same time. If that goes wrong too, another follows, up to three. Up to version 1.9.1 it was the very same problem, which can be answered by remembering what was typed a few seconds ago (A13).
- **Nothing twice.** No problem comes twice in a session, nor twice in a day in coach sessions, unless a type has run out: the × and ÷ types have 66 to 121 problems each. That holds when a session is played again, too.
- **Pace bar.** A target time for each exact problem, starting at 0.9× your typical time. It tightens by 1.5% when beaten and eases by 2.8% when not, which settles at about two beaten in three. Nothing happens when it runs out.
- **First step after a miss.** For example `12 × 47` shows "Try 470 + 94". The question stays open and the answer is not given. Never shown in Normal, Benchmark or checkpoint games.
- **Easier to harder** within each type, using the pace model.

### 6.4 Problem book (`deck.ts`)

Every × and ÷ problem in the Normal range that you miss or are clearly slow on is kept. Slow means over 1.6× your usual time for that problem **at the time**, so getting faster does not fill the book with old answers. It can return from the next day, then 3 and 7 days after each clean answer. Three clean answers on separate days clear it; a miss starts it again. A Score builder brings back at most five.

**Not + and −.** A Normal game draws × and ÷ from about 1,000 problems each, so one of them comes round again in some 70 games. It draws + and − from nearly 10,000 each, so there it takes some 650. An exact + or − problem is not worth coming back to; its type is.

### 6.5 What the simulations say

**These are results for the coach up to version 1.9.1.** What changed in 1.10 is at the end of this section, before "How it was done".

**Does the coach beat plain Normal games? Nobody knows yet.** In simulation it depends on assumptions that nobody has measured: mainly how often people find a quicker method by themselves, how much a method the app shows them helps, and whether practising against the pace bar teaches more than practising without it. **Where the coach's extras are assumed to do nothing special, the coach is behind.**

Difference in the true Normal score after four weeks, coach minus plain games, for the same practice minutes:

| What is assumed | Points (95% interval) | Median | Coach ahead for |
|---|---|---|---|
| **Neutral:** re-tests, pace bar and methods do nothing special | **−0.72** (−0.81 to −0.64) | −0.49 | 9% of 300 learners |
| Helpful: all of them work | +6.22 (+5.71 to +6.73) | +4.98 | 100% of 300 |
| Harmful: all of them harm | −3.56 (−3.89 to −3.23) | −2.58 | 0% of 300 |
| Varied: each drawn from the ranges below | +0.84 (+0.67 to +1.01) | +0.56 | 64% of 1,000 |

- **By the rules fixed in advance the result is "it depends".** The varied average only reflects which ranges were chosen, and they lean towards the coach: a shown method can help but never harm, and hardly anyone finds one alone.
- For scale, four weeks of plain games brought 9.8 points for the middle learner (14.6 on average, pulled up by a few very fast ones). A single game varies by 4 to 5 points.

**Where the answer flips.** With everything else varied, the coach falls behind plain games when:

| Assumption | Coach behind when |
|---|---|
| Speed gained from a shown method | below about 7% |
| Chance that one shown first step changes the method | below about 2% |
| What an answer against the pace bar teaches | below about 0.9 of a normal answer |
| What a re-test teaches (the same problem again) | below about half of a new problem |
| Chance of finding a better method alone (added later) | above about 1 in 200 answers |

The last row and the next table were **added after the planned results and a first review.** They use 150 of the same learners, so each figure is good to about ±0.4.

| One thing changed (added later) | Coach minus plain |
|---|---|
| As planned: 1 answer in 1,000 finds a better method alone | +0.96 (+0.51 to +1.40) |
| 0.3 in 1,000 | +1.21 (+0.74 to +1.68) |
| 3 in 1,000 | +0.37 (−0.03 to +0.77) |
| 10 in 1,000 | −0.41 (−0.74 to −0.09) |
| 30 in 1,000 | −0.59 (−0.93 to −0.25) |
| The shown methods change nothing | −0.53 (−0.84 to −0.23) |
| The shown methods are 10% slower than their own way | −2.02 (−2.38 to −1.65) |
| Answers at full hurry teach 30% less | −0.08 (−0.48 to +0.32) |

**What each part does,** as the coach without it minus the coach as it is. Below zero means the part helps:

| Taken out | Neutral world (100 learners) | Varied (400 learners) |
|---|---|---|
| Methods | +0.24 (+0.17 to +0.30) | −0.99 (−1.16 to −0.82) |
| Re-tests | +0.03 (−0.03 to +0.09) | −0.27 (−0.43 to −0.12) |
| Pace bar | 0 | −0.20 (−0.39 to −0.01) |
| Problem book | +0.19 (+0.10 to +0.29) | +0.26 (+0.17 to +0.35) |
| Targeting | +0.45 (+0.32 to +0.58) | +0.34 (+0.25 to +0.43) |
| Half the targeting | +0.20 (+0.11 to +0.28) | +0.18 (+0.09 to +0.27) |
| Targeting and problem book (added later) | +0.59 (+0.44 to +0.75) | +0.61 (+0.50 to +0.71) |

- **Targeting and the problem book cost a little** instead of helping. They ask slower problems, so there are fewer answers in the same time. Types picked at random do as well as the coach's choice (−0.04, −0.14 to +0.07).
- **Hurrying helps the coach here,** although it brings more errors: +0.47 (+0.04 to +0.90) from no hurry to full. Quicker answers mean more of them, and each is assumed to teach as much. Let hurried answers teach 30% less and the coach's lead is gone.

**The engine was not changed because of this.** Taking out targeting and the problem book passed rules 1 to 4, but it was thought of after seeing the results, and rule 5, the same again on new learners, has not been run. It also rests on something the ranges never varied: that an answer teaches the same however long it took, which favours whatever asks quick questions. And its advantage is gone if knowing one exact problem makes it 50% quicker.

#### Since version 1.10: another problem of the type, or the same one

The coach now follows a miss with another problem of the type, brings back at most five problems from the book, × and ÷ only, and ignores typos. This is the same coach with only the old rule put back, the very same problem after a miss, **minus** the coach as it is:

| What a repeat is assumed to teach, against a new problem | Points after four weeks |
|---|---|
| **Neutral:** as much | +0.04 (−0.03 to +0.10), 100 learners |
| Helpful: 2.5 times as much | +1.58 (+1.16 to +2.01), 60 learners |
| Harmful: 0.3 times as much | −0.82 (−1.04 to −0.60), 60 learners |
| Varied: ¼ to 4 times, 1.35 on average | +0.45 (+0.09 to +0.80), 100 learners |

- **The simulation cannot decide this.** The answer is whatever a repeat is assumed to teach, and nobody has measured that. By the rules fixed in advance, too, it is "it depends".
- The two are level when a repeat teaches about 0.9 times as much as a new problem. That is for learners who answer a repeat a quarter quicker. For learners who miss more and are no quicker on a repeat, it is about 1.5 times.
- **So the rule was changed for other reasons.** Some 15 seconds later, an answer can be remembered instead of worked out. What evidence there is on that favours a longer gap (RESEARCH.md A13). And the exact problem, if it is + or −, hardly ever comes up again (§6.4).

`npm run simulate -- --policies coach,sameAgain --world neutral` runs the comparison.

#### How it was done

`tests/learner.ts` is a simulated learner, and `npm run simulate` compares ways of practising on many of them. **It cannot show what happens to real people,** only what would follow *if* the assumptions held. What would show it is in `docs/TESTING.md`.

**What is compared.** The learner's true average Normal score the day after four weeks of practice, never the app's own projection, on the same learners. The rules for calling a result were fixed before the coach was compared with anything. They are at the top of `scripts/compare-coach.ts`, with everything added later marked.

**What is assumed.** Each learner draws a value for every row from the whole range. The sources give at most a direction, mostly from other material or from children. **Every size is a guess**, which is why the ranges are wide.

| Assumption | Range | Why | Basis |
|---|---|---|---|
| What a re-test teaches, against a new problem | ¼ to 4 times | More: recalling works better than re-studying, and feedback adds to it (Rowland, A4); relearning on several days lasts (Rawson & Dunlosky, A12). Less: a re-test comes about 15 seconds later, and spreading practice out is what helps (Cepeda, A5). | Extrapolated both ways: none of these tested a repeat within a session |
| What an answer against the pace bar teaches | ⅔ to 1½ times | More: speeded practice built fluency better in some conditions (Fuchs, A10), and in adults only with practice every day or two (Jazbutis, A12), so the benefit is limited to that. Less: untimed practice helped related facts (Jazbutis). A Normal game is timed already, so "no difference" is just as plausible. | Arithmetic, but not a pace bar inside a timed game |
| Hurrying for the pace bar | none to 10% quicker with twice the errors | People trade accuracy for speed (Heitz, A9). | Direction only |
| What an answer teaches after a wrong first try | −½ to 1½ | Below 0: errors strengthen wrong associations (Siegler, A1). Above 1: a corrected error might teach more than an easy success. | Below 0 from children; above 1 a guess. Applies to plain games too |
| Speed gained from the shown method | 0 to 30% per type | Learning curves jump when a method changes (Donner & Hardy, A12). | Direction only. **Never negative, which favours the coach** |
| Slowdown at first with a new method | 0 to 40%, fading over 30 answers | | Guess |
| Chance that one shown first step changes the method | 1 to 30% | | Guess |
| Speed gained by knowing one exact × or ÷ problem | 0 to 50% | Training moved the trained problems, and only those, from calculating towards recalling (Delazer, A1). | Direction only. That it fades with a half-life of 7 days, doubling with each further day the problem is met, is a guess in the spirit of Settles & Meeder (A5), who estimate half-lives from data |
| Answers of one type a day before returns fade | 15 to 150 | The same minutes did more when split over the day (Schutte, A12). | Extrapolated: not about one type among others |
| Benefit reaching each related type | 0 to 25% | Practising × did not fully train the matching ÷ (Rickard, A1). | Extrapolated: that is between operations, this is within one |
| Practice benefit fading per day | 0 to 2% | | Guess |
| How much faster narrow × and ÷ types improve | 1 to 4 times | Smaller pools of problems (§6.2). | Guess |

**Also guessed, and the same for everyone:** half the types have a quicker method the learner does not use yet, and only 1 answer in 1,000 finds it without help, in any kind of game; a problem repeated within a session is 25% quicker with half the errors; without a clock people are 25% slower with 30% fewer errors; reading a first step takes half a second. Learners start between 15 and 65 (median 34), practise 5, 10 or 15 minutes on 3, 5 or 7 days a week, and learn at a speed set so that plain Normal games give about 12 points in four weeks at 10 minutes on weekdays, in line with what people report (A12).

**Quirks to know about:**
- A re-test is quicker than a new problem and, in the neutral world, teaches as much. That could favour re-tests, but it came to nothing measurable there (last table).
- Knowing an exact problem by heart grows with every meeting. What re-tests and wrong first tries teach is applied to the type only.
- The "greedy chooser" in the script picks the type that pays most right now from the learner's true speeds. It ignores methods and known problems and does not plan ahead, so it is a reference and **not a ceiling**. It beat plain games by 1.06 points (+0.93 to +1.19).

**Not modelled:** motivation, boredom, tiredness, skipping days, and whether anyone looks at the pace bar.

**Earlier results,** from the simpler learner used until version 1.7, which modelled targeting only:

- **The old engine did worse than simply playing Normal games,** by 1 to 4 points after 15 days.
- **The new targeting is level with plain play:** between 0.8 points behind and 0.3 ahead after three weeks. A greedy chooser, which can see the learner's true speeds, gained about 0.3 to 1.7 points over 12 days.

## 7. Reports

- **Explanations.** Every plan carries its reasons, the statistics behind them, its goal and its question mix. The Train tab shows all of it.
- **After a coach session** the report gives the projected score before and after, how often the pace was beaten, how the next question of the same type went after each miss, and how many typos were put right at once.
- **Claims of change** (`insights.ts`) need ≥ 8 timed answers on both sides and a 10% difference in medians, or a two-proportion z-test at about 95% for accuracy. Otherwise the report says "no clear change".

## 8. Known limitations

- **Difficulty is a heuristic, not learned per item.** With one user, item difficulty and ability are hard to separate; ratings absorb per-skill offsets instead.
- **Speed is relative to the user's own typical skill.** A user who is uniformly slow sees no "slow" skills. In that case the Speed mode and absolute medians are the tools.
- **The forecast assumes the curve keeps its shape.** Real progress can jump when a method changes (A12). A checkpoint will show it; the forecast will lag by a few days.
- **"Effective practice days" is a design choice.** Spreading practice out is well supported; the exact formula is not.
- **Changing the planned days per week recomputes past goals too,** because goals are derived from history and not stored.
- **The thresholds are reasonable defaults, not validated parameters.** This applies to 15/25 observations, 85/95% accuracy, 1.25× speed, and the review intervals. The Benchmark mode exists so their real effect can be checked over time (H2).
- **Typos are told from mistakes by a rule of thumb** (§3.7). It assumes a phone's number pad, and it will take some small miscalculations for typos and some slow typos for mistakes. Someone who types on the number row of a keyboard has other neighbours, so there it finds fewer.
