# Adaptive engine

The engine is deterministic and runs on the device. It uses no AI service and makes no network calls. Its code lives in `src/engine/`, and its tests in `tests/engine.test.ts`. The evidence behind each choice is in `RESEARCH.md`, with section references such as A8 below. Thresholds marked **(tunable)** are design choices, not research findings.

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
| Needs accuracy | window accuracy < 85% |
| Accurate but slow | accuracy ≥ 85% and speed ratio ≥ 1.25× |
| Strong | ≥ 25 answers, accuracy ≥ 95%, speed ratio ≤ 1.05× |
| Developing | anything else |

"Slow" and "inaccurate" are deliberately separate. A skill is never assessed from fewer than 15 answers.

### 3.4 Trend: telling a bad day from a real decline

The trend compares the last two sessions that had at least 5 answers in the skill against the up-to-80 answers before them.

- **Deteriorated:** *each* of the two sessions was worse on its own, by ≥ 10 accuracy points or ≥ 20% slower for its difficulty. One bad session can never trigger it.
- **Dip (fatigue?):** the same pattern, but both sessions were fatigue-flagged.
- **Improving:** ≥ 10% faster with accuracy not down more than 5 points, **or** accuracy up ≥ 8 points without being slower.
- **Stagnating:** at least 4 sessions and 60 answers, with less than 5% change in speed and less than 3 points in accuracy.
- **Steady / –:** otherwise, or when there is too little history.

### 3.5 Fatigue flag (heuristic H3)

Within one session of at least 24 answers, the last third is compared with the first third, using difficulty-adjusted times. The session is flagged if the last third is ≥ 30% slower, or ≥ 15% slower *and* 10 or more points less accurate. Flagged sessions count half in ratings and are named in the report.

### 3.6 Spaced review of mastered skills (A5, hypothesis H1)

A skill enters review when a session shows it at ≥ 90% accuracy and ≤ 1.15× speed (with ≥ 3 answers), after it already has 25+ answers at ≥ 95% window accuracy. Its first review is due 1 day later. A session after the due date that passes the same test doubles the interval, capped at 30 days. A failed review resets it to 1 day.

## 4. Choosing a session (`planner.ts`)

The planner runs these rules in order:

1. **Calibration.** Used when there are fewer than 120 answers, or fewer than 4 main categories with 15+ answers each. The session is a Normal 120-second game.
2. **Variety guard.** If the last two adaptive sessions had the same type and the same first focus skill, the next one is **Mixed retention**.
3. **Accuracy (C).** Used when any skill needs accuracy. Focus is up to 2 skills, ranked by `(1 − accuracy) · √n`:
   - **Format:** 30 questions, untimed.
   - **Structure:** the first 35% is blocked on the focus skills, then mixed.
   - **Targets:** expected score 0.68 easing to 0.55, and an accuracy objective of 95%.
4. **Weakness (A).** Used when any skill has deteriorated.
5. **Speed (B).** Used when any skill is accurate but slow. Focus is ranked by `log(ratio) · √n`:
   - **Format:** 90 seconds, targeting an expected score of about 0.7 (easy items).
   - **Objectives:** a focus median of 85% of the current median, and ≥ 95% accuracy.
6. **Weakness (A).** Used for the weakest *developing* skills. The session lasts 120 seconds and ramps from comfortable (0.62) to challenging (0.45).
7. **Mixed retention (D).** Used when every skill is strong. About 40% of questions come from due reviews.

**Other rules:**
- **Pattern tags vs main categories.** A pattern tag such as ×7 is targeted only when it is **clearly worse than every main category of its operation**: 15% slower, or 1.5× the error rate. Otherwise its main category already explains the weakness. For example, "×7 slow, everything else fine" targets ×7. "Large multiplication slow" targets that category, not every times table.
- **Never one-sided.** Every planned session mixes question roles:
  - **Focus:** about 55%, or 70% in accuracy sessions.
  - **Near mastery:** about 15%. These are the developing skills with the highest accuracy.
  - **Review:** about 15%. These are due reviews, or else the strong skill practised least recently.
  - **Normal-mode questions:** the rest.
- **Overrides.** The user can override the type: Weakness, Speed, Accuracy, Retention or Mixed. They can also pick any focus skill or operation. Settings → Adaptive challenge shifts every target by ±0.08.

## 5. Choosing each question (`sampler.ts`)

For question *i*, the sampler takes these steps:

1. Pick a plan component by weight. During the blocked phase it picks only focus components. It never picks the same skill three times in a row when there is a choice.
2. Compute the target expected score from the start-to-end ramp, then the **target difficulty** β\* = θ − E⁻¹(target).
3. Generate 14 random questions in that skill and keep the one with difficulty closest to β\*. A question shown in the last 8 is avoided.
4. After each answer, update an in-session copy of the ratings. Difficulty therefore adapts *within* the session too: fast correct answers raise it, and errors lower it. A unit test checks this.

## 6. Explanations and reports

- **Explanations.** Every plan carries:
  - **reasons:** plain sentences quoting the statistic that triggered them;
  - **evidence:** the status, accuracy, n, median and speed ratio for each focus skill;
  - **objectives** and a goal;
  - the **question mix** with its percentages.

  The Train tab shows all of this, plus the full skill table.
- **Reports** (`insights.ts`) only claim a change when:
  - **for times:** both sides have ≥ 8 timed answers and the medians differ by ≥ 10%;
  - **for accuracy:** a two-proportion z-test passes at about 95% (|z| > 1.96).

  Otherwise the report says "no clear change", or that there are too few answers to compare. Score trends need at least 3 earlier games with the same rules. There is no motivational filler.

## 7. Known limitations

- **Difficulty is a heuristic, not learned per item.** With one user, item difficulty and ability are hard to separate; ratings absorb per-skill offsets instead.
- **Speed is relative to the user's own typical skill.** A user who is uniformly slow sees no "slow" skills. In that case the Speed mode and absolute medians are the tools.
- **The thresholds are reasonable defaults, not validated parameters.** This applies to 15/25 observations, 85/95% accuracy, 1.25× speed, and the review intervals. The Benchmark mode exists so their real effect can be checked over time (H2).
- **"Right first time" counts typos as errors.** The engine cannot tell a slip from a retrieval error.
