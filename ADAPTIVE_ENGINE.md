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

- **Accuracy:** first-try accuracy, with a Wilson 95% interval.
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

## 4. Sessions you pick by hand (`planner.ts`)

Speed, Accuracy, Retention, Mixed and Focus sessions are built from the skill profile. Each one mixes focus skills with near-mastery, review and Normal questions, except Focus, which is only the skill you chose. A pattern tag such as ×7 is targeted only when it is clearly worse than every main category of its operation.

For these sessions the sampler aims at an expected score. It takes the target from the session's start-to-end ramp, computes the target difficulty β\* = θ − E⁻¹(target), generates 14 questions in the skill and keeps the closest. Ratings update after each answer, so difficulty adapts within the session.

## 5. Where you are, and where you should be

### 5.1 Pace model (`pace.ts`)

```
log(time) = a + b·difficulty + Σ wᵢ·featureᵢ
```

The features describe the problem: operation, carries or borrows, size of the smaller number, digits to type, times-table family, whether the ones carry over, and so on. The weights are fitted to your answers by ridge regression, which holds them near zero until the data supports them. One more feature marks untimed sessions, so being unhurried is not mistaken for being slow.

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
3. **Method work.** Untimed, 24 questions, one problem type, with the first step worked out for the first three. Used when overall accuracy is clearly below 85%, when a focus type is clearly below 85%, or when it is **stuck**: 60+ answers over 6+ days in three weeks with no gain. At most one session in four.
4. **Score builder.** The default: 120 seconds.
   - about half on the top type of each family (+, −, ×, ÷), shared by priority;
   - about a sixth from the problem book;
   - up to 8% on types with fewer than 12 answers;
   - the rest Normal questions.

### 6.3 Inside a coach session (`sampler.ts`)

- **Re-tests.** A miss, or an answer 1.6× slower than usual for that problem, comes back 4 to 6 questions later, up to three times.
- **Pace bar.** A target time for each exact problem, starting at 0.9× your typical time. It tightens by 1.5% when beaten and eases by 2.8% when not, which settles at about two beaten in three. Nothing happens when it runs out.
- **First step after a miss.** For example `12 × 47` shows "Try 470 + 94". The question stays open and the answer is not given. Never shown in Normal, Benchmark or checkpoint games.
- **Easier to harder** within each type, using the pace model.

### 6.4 Problem book (`deck.ts`)

Every Normal-range problem you miss or are clearly slow on is kept. It can return from the next day, then 3 and 7 days after each clean answer. Three clean answers on separate days clear it; a miss starts it again. × and ÷ problems come first, because a Normal game draws them from a pool nine times smaller than + and −.

### 6.5 What the simulations say

`tests/learner.ts` is a simulated learner and `npm run simulate` compares ways of practising on many of them. **It cannot show what happens to real people.** It shows what would follow *if* the assumptions held, and which of them the answer hangs on.

**What is compared.** The learner's true average Normal score the day after four weeks of practice, for the same practice minutes, on the same learners. The rules for calling a result were fixed before the coach was compared with anything; they are at the top of `scripts/compare-coach.ts`.

**What is assumed.** Each learner draws a value for every row from the whole range. The sources give at most a direction; **every size is a guess**, which is why the ranges are wide.

| Assumption | Range | Why |
|---|---|---|
| What a re-test teaches, against a new problem | ¼ to 4 times | More: recalling something missed, with feedback, is strong practice (Rowland, A4; Rawson & Dunlosky, A12). Less: 4 to 6 questions later is about 15 seconds, and short gaps teach little (Cepeda, A5). All of that is verbal material. |
| What an answer against the pace bar teaches | ⅔ to 1½ times | More: speeded practice built fluency better (Fuchs, A10; Jazbutis, A12, only with practice every day or two, so the benefit is limited to that). Less: untimed practice carried over better to related facts (Jazbutis). A Normal game is timed already, so "no difference" is just as plausible. |
| Hurrying for the pace bar | none to 10% quicker with twice the errors | People trade accuracy for speed (Heitz, A9). |
| What an answer teaches after a wrong first try | −½ to 1½ | Below 0: the mistake is what gets learned (Siegler, A1). Above 1: a corrected mistake teaches more (Rowland, A4). Applies to plain games too. |
| Speed gained from a better method | 0 to 30% per type | Learning curves jump when a method changes (Donner & Hardy, A12). |
| Slowdown at first with a new method | 0 to 40%, fading over 30 answers | Guess. |
| Chance that one shown first step changes the method | 1 to 30% | Guess. Half the types have nothing to gain, and 1 answer in 1,000 finds the method without help, in plain games too. |
| Speed gained by knowing one exact × or ÷ problem | 0 to 50% | Gains are largely problem-specific (Delazer, A1). It fades unless the problem returns on later days, with a half-life that doubles each time (Settles & Meeder, A5). |
| Answers of one type a day before returns fade | 15 to 150 | Practice within a day pays less and less (Schutte, A12). |
| Benefit reaching each related type | 0 to 25% | Transfer is poor but not zero (Rickard, A1). |
| Practice benefit fading per day | 0 to 2% | Guess; see the limitation in A5. |
| How much faster narrow × and ÷ types improve | 1 to 4 times | Smaller pools of problems (§6.2). |

Fixed guesses: a problem repeated within a session is 25% quicker with half the errors; without a clock people are 25% slower with 30% fewer errors; reading a first step takes half a second. Learners start between 15 and 65 (median 34), practise 5, 10 or 15 minutes on 3, 5 or 7 days a week, and learn at a speed set so that plain Normal games give about 12 points in four weeks at 10 minutes on weekdays, in line with what people report (A12).

**Not modelled:** motivation, boredom, tiredness, skipping days, and whether anyone looks at the pace bar.

**Earlier results,** from the simpler learner used until version 1.7, which modelled targeting only:

- **The old engine did worse than simply playing Normal games,** by 1 to 4 points after 15 days.
- **The new targeting is level with plain play:** between 0.8 points behind and 0.3 ahead after three weeks. Even a perfect chooser, which can see the learner's true state, gains only about 0.3 to 1.7 points over 12 days.

## 7. Reports

- **Explanations.** Every plan carries its reasons, the statistics behind them, its goal and its question mix. The Train tab shows all of it.
- **After a coach session** the report gives the projected score before and after, how often the pace was beaten, and how many misses were put right.
- **Claims of change** (`insights.ts`) need ≥ 8 timed answers on both sides and a 10% difference in medians, or a two-proportion z-test at about 95% for accuracy. Otherwise the report says "no clear change".

## 8. Known limitations

- **Difficulty is a heuristic, not learned per item.** With one user, item difficulty and ability are hard to separate; ratings absorb per-skill offsets instead.
- **Speed is relative to the user's own typical skill.** A user who is uniformly slow sees no "slow" skills. In that case the Speed mode and absolute medians are the tools.
- **The forecast assumes the curve keeps its shape.** Real progress can jump when a method changes (A12). A checkpoint will show it; the forecast will lag by a few days.
- **"Effective practice days" is a design choice.** Spreading practice out is well supported; the exact formula is not.
- **Changing the planned days per week recomputes past goals too,** because goals are derived from history and not stored.
- **The thresholds are reasonable defaults, not validated parameters.** This applies to 15/25 observations, 85/95% accuracy, 1.25× speed, and the review intervals. The Benchmark mode exists so their real effect can be checked over time (H2).
- **"Right first time" counts typos as errors.** The engine cannot tell a slip from a retrieval error.
