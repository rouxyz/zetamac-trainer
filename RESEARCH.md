# Research notes

This document records what the training design rests on. It covers two areas: the evidence about mental arithmetic practice, and the platform facts about iOS PWAs. It separates three kinds of claim:

- **Experimental:** shown experimentally, ideally in arithmetic.
- **Extrapolation:** shown for other material; applying it to arithmetic is a reasonable step.
- **Hypothesis:** a design choice that the app's own data will have to justify.

**How the citations were checked.** Every paper below was looked up on Crossref (`api.crossref.org`) while this document was written. The authors, year, title, journal, volume and pages match the Crossref record. The DOI links resolve through doi.org. The findings summarised are standard results of these papers. Read the originals before relying on fine details such as exact effect sizes.

---

## Part A — Mental arithmetic training

### A1. What "getting faster" at arithmetic actually is

| Source | Finding | Evidence |
|---|---|---|
| Logan (1988), *Toward an instance theory of automatization*, Psychological Review 95(4), 492–527. [doi:10.1037/0033-295X.95.4.492](https://doi.org/10.1037/0033-295X.95.4.492) | Skill becomes automatic when the learner switches from running an algorithm to retrieving stored instances. Each practised instance adds to memory, and retrieval wins the "race" more often as instances accumulate. Speed-up follows a power function of practice. | Strong theory with wide experimental support, including alphabet-arithmetic tasks. |
| Siegler (1988), *Strategy choice procedures and the development of multiplication skill*, JEP: General 117(3), 258–275. [doi:10.1037/0096-3445.117.3.258](https://doi.org/10.1037/0096-3445.117.3.258) | People pick between retrieval and back-up strategies, problem by problem. Errors made during retrieval strengthen wrong associations. | Experimental (children, multiplication). |
| Delazer et al. (2003), *Learning complex arithmetic — an fMRI study*, Cognitive Brain Research 18(1), 76–88. [doi:10.1016/j.cogbrainres.2003.09.005](https://doi.org/10.1016/j.cogbrainres.2003.09.005) | Training specific complex multiplication problems shifts brain activation from calculation areas towards retrieval areas, and only for the trained items. | Experimental, small adult sample. |
| Rickard, Healy & Bourne (1994), *On the cognitive structure of basic arithmetic skills: Operation, order, and symbol transfer effects*, JEP: LMC 20(5), 1139–1153. [doi:10.1037/0278-7393.20.5.1139](https://doi.org/10.1037/0278-7393.20.5.1139) | Practice gains on specific facts transfer poorly to other operations: practising multiplication does not fully train the matching division. | Experimental (adults). |
| Campbell & Graham (1985), *Mental multiplication skill: Structure, process, and acquisition*, Canadian J. of Psychology 39(2), 338–366. [doi:10.1037/h0080065](https://doi.org/10.1037/h0080065) · Ashcraft (1992), *Cognitive arithmetic: A review of data and theory*, Cognition 44, 75–106. [doi:10.1016/0010-0277(92)90051-I](https://doi.org/10.1016/0010-0277(92)90051-I) | **The problem-size effect.** Larger operands are answered more slowly and less accurately, even among simple facts. Errors cluster on neighbouring products of the same times-table. | Very strong; one of the most replicated findings in cognitive arithmetic. |
| Campbell & Xue (2001), *Cognitive arithmetic across cultures*, JEP: General 130(2), 299–315. [doi:10.1037/0096-3445.130.2.299](https://doi.org/10.1037/0096-3445.130.2.299) | Adults still use procedures (not retrieval) for a sizeable share of simple problems, especially subtraction and division. How much they do so varies with education. | Experimental. |

**Implications for the app:**

- Improvement is largely **item- and operation-specific**. So the engine tracks performance per skill category, not just per operation. It treats subtraction and division as separate skills from addition and multiplication. It does not assume one skill transfers to the other.
- Difficulty depends strongly on **operand size**, so item difficulty is modelled from size and structure (see `ADAPTIVE_ENGINE.md`).
- The engine targets **retrieval-level speed**. A skill that is accurate but slow is probably still being *computed* rather than *retrieved*. That justifies a separate "speed development" session type. (This reading is an extrapolation from Logan and Delazer.)
- Siegler's point that retrieval errors strengthen wrong associations argues for **showing the error at once**. The user must then enter the correct answer, so the right association is the one practised last. (Extrapolation.)

### A2. Carrying, borrowing and working memory

| Source | Finding | Evidence |
|---|---|---|
| Imbo, Vandierendonck & Vergauwe (2007), *The role of working memory in carrying and borrowing*, Psychological Research 71, 467–483. [doi:10.1007/s00426-006-0044-8](https://doi.org/10.1007/s00426-006-0044-8) | Carry and borrow operations cost extra time and errors. They load the central executive, and the cost grows with the number of carries or borrows. | Experimental (adults). |
| Fürst & Hitch (2000), *Separate roles for executive and phonological components of working memory in mental arithmetic*, Memory & Cognition 28(5), 774–782. [doi:10.3758/BF03198412](https://doi.org/10.3758/BF03198412) | Multi-digit mental arithmetic loads both the executive and the phonological loop. Carrying specifically depends on the executive. | Experimental. |
| Ashcraft & Kirk (2001), *The relationships among working memory, math anxiety, and performance*, JEP: General 130(2), 224–237. [doi:10.1037/0096-3445.130.2.224](https://doi.org/10.1037/0096-3445.130.2.224) | Maths anxiety reduces working memory available for arithmetic, and carry problems suffer most. | Experimental. |
| Melby-Lervåg & Hulme (2013), *Is working memory training effective? A meta-analytic review*, Developmental Psychology 49(2), 270–291. [doi:10.1037/a0028228](https://doi.org/10.1037/a0028228) | Working-memory training produces near-transfer gains only; there is no reliable far transfer to arithmetic. | Meta-analysis; strong. |

**Implications for the app:**

- Carries and borrows are distinct, measurable skill categories, so the engine tags every problem with its carry or borrow count.
- The app does **not** include generic "brain training" or working-memory games. The evidence says they would not improve arithmetic, which is the goal here.
- The app avoids adding pressure without a purpose. Accuracy sessions run without a countdown (an extrapolation from Ashcraft & Kirk). Wrong answers cost no points.

### A3. Deliberate practice

| Source | Finding | Evidence |
|---|---|---|
| Ericsson, Krampe & Tesch-Römer (1993), *The role of deliberate practice in the acquisition of expert performance*, Psychological Review 100(3), 363–406. [doi:10.1037/0033-295X.100.3.363](https://doi.org/10.1037/0033-295X.100.3.363) | Expert performance is linked to practice that is effortful, targets specific weaknesses, and gives immediate feedback, as opposed to merely playing the activity. | Influential, but mostly correlational. |
| Macnamara, Hambrick & Oswald (2014), *Deliberate practice and performance in music, games, sports, education, and professions: A meta-analysis*, Psychological Science 25(8), 1608–1618. [doi:10.1177/0956797614535810](https://doi.org/10.1177/0956797614535810) | Deliberate practice explains a meaningful but modest share of performance variance, and much less in some domains, education included. | Meta-analysis; strong evidence that the effect is real but smaller than often claimed. |

**Implications for the app:**

- The value over plain Zetamac is *targeting*: sessions aim at measured weaknesses, with immediate feedback.
- Session reports describe what was measured. Forecasts are kept apart from them on the Progress page, always as a range (A12).

### A4. Retrieval practice (testing effect)

| Source | Finding | Evidence |
|---|---|---|
| Roediger & Karpicke (2006), *Test-enhanced learning*, Psychological Science 17(3), 249–255. [doi:10.1111/j.1467-9280.2006.01693.x](https://doi.org/10.1111/j.1467-9280.2006.01693.x) | Retrieving information produces better long-term retention than re-studying it. | Experimental (prose). |
| Rowland (2014), *The effect of testing versus restudy on retention: A meta-analytic review of the testing effect*, Psychological Bulletin 140(6), 1432–1463. [doi:10.1037/a0037559](https://doi.org/10.1037/a0037559) | The testing effect is robust. It is larger when tests are followed by feedback. | Meta-analysis; strong. |

**Implications for the app.** Every question in the app is already a retrieval attempt. This supports the core design (answer, don't study) and the immediate feedback on errors. Applying the testing effect to arithmetic facts is a reasonable extrapolation. Most studies used verbal material.

### A5. Spacing and distributed practice

| Source | Finding | Evidence |
|---|---|---|
| Cepeda et al. (2006), *Distributed practice in verbal recall tasks: A review and quantitative synthesis*, Psychological Bulletin 132(3), 354–380. [doi:10.1037/0033-2909.132.3.354](https://doi.org/10.1037/0033-2909.132.3.354) | Spreading practice across sessions beats massing it into one session, for long-term retention. | Meta-analysis; strong, for verbal recall. |
| Cepeda et al. (2008), *Spacing effects in learning: A temporal ridgeline of optimal retention*, Psychological Science 19(11), 1095–1102. [doi:10.1111/j.1467-9280.2008.02209.x](https://doi.org/10.1111/j.1467-9280.2008.02209.x) | The best gap between study sessions grows with how long the material must be retained. | Experimental, large sample. |
| Settles & Meeder (2016), *A trainable spaced repetition model for language learning*, ACL 2016, 1848–1858. [doi:10.18653/v1/P16-1174](https://doi.org/10.18653/v1/P16-1174) | Half-life regression: estimate each item's memory half-life from its practice history, then schedule reviews as recall decays. | Large observational dataset (Duolingo); applied model. |

**Implications for the app:**

- Mastered skills are not dropped. They become **due for review** on an expanding schedule: 1, 2, 4, 8… days, capped at 30. A failed review shortens the gap again.
- Every adaptive session reserves a share of questions for due reviews (a design choice, see the engine doc).
- **Limitation.** Spacing research is mostly about facts that are *forgotten*. Arithmetic fluency in an adult who practises often may decay differently. The interval schedule is therefore a **hypothesis** (H1 below), not a validated parameter.

### A6. Interleaved practice

| Source | Finding | Evidence |
|---|---|---|
| Rohrer & Taylor (2007), *The shuffling of mathematics problems improves learning*, Instructional Science 35, 481–498. [doi:10.1007/s11251-007-9015-8](https://doi.org/10.1007/s11251-007-9015-8) | Mixing problem types during practice improved later test scores compared with blocked practice, even though performance *during* practice was worse. | Experimental (maths problem solving). |
| Rohrer, Dedrick & Stershic (2015), *Interleaved practice improves mathematics learning*, J. Educational Psychology 107(3), 900–908. [doi:10.1037/edu0000001](https://doi.org/10.1037/edu0000001) | A classroom study found interleaved maths practice improved delayed test scores substantially. | Experimental (classroom). |
| Brunmair & Richter (2019), *Similarity matters: A meta-analysis of interleaved learning and its moderators*, Psychological Bulletin 145(11), 1029–1052. [doi:10.1037/bul0000209](https://doi.org/10.1037/bul0000209) | Interleaving helps when the categories are hard to tell apart and choosing the strategy is part of the task. It can hurt with some material, such as words. | Meta-analysis; moderate effect, strongly moderated. |
| Kornell & Bjork (2008), *Learning concepts and categories: Is spacing the "enemy of induction"?*, Psychological Science 19(6), 585–592. [doi:10.1111/j.1467-9280.2008.02127.x](https://doi.org/10.1111/j.1467-9280.2008.02127.x) | Learners believe blocked practice works better even when interleaved practice outperforms it. | Experimental. |

**Implications for the app:**

- The interleaving studies were about *choosing a solution method* (for example, which formula applies). For a Zetamac-style drill the operation is printed on screen, so the benefit for pure fact retrieval is **less certain** (extrapolation).
- The design compromise:
  - **Accuracy sessions** start blocked, so the user can consolidate a procedure.
  - **Weakness sessions** use a weighted *mix* of target and other skills.
  - **Mixed-retention sessions** interleave fully.
- Kornell & Bjork explain why the app tells the user that mixed sessions *feel* harder, so that a lower in-session score is not misread as getting worse.

### A7. Feedback

| Source | Finding | Evidence |
|---|---|---|
| Kluger & DeNisi (1996), *The effects of feedback interventions on performance*, Psychological Bulletin 119(2), 254–284. [doi:10.1037/0033-2909.119.2.254](https://doi.org/10.1037/0033-2909.119.2.254) | Feedback improves performance on average, but about a third of feedback interventions *reduced* performance. Feedback aimed at the person (self or ego) rather than the task tends to be the harmful kind. | Meta-analysis; strong. |
| Hattie & Timperley (2007), *The power of feedback*, Review of Educational Research 77(1), 81–112. [doi:10.3102/003465430298487](https://doi.org/10.3102/003465430298487) | Effective feedback answers three questions: where am I going, how am I going, where to next. | Review, largely synthesis-based. |
| Shute (2008), *Focus on formative feedback*, Review of Educational Research 78(1), 153–189. [doi:10.3102/0034654307313795](https://doi.org/10.3102/0034654307313795) | Immediate feedback suits procedural skills and novice learners; delayed feedback can help transfer. Feedback should be specific and should not be praise-centred. | Review. |

**Implications for the app:**

- **Item-level feedback is immediate:** the answer box turns red and the correct answer can be shown.
- **Session-level feedback is task-focused:** "your borrowing subtraction median went from 2.4 s to 2.0 s", never "great job!".
- Every report has a "where to next" line, which is the next recommended session.
- There are no streak guilt messages, badges or praise.

### A8. Difficulty targeting

| Source | Finding | Evidence |
|---|---|---|
| Wilson, Shenhav, Straccia & Cohen (2019), *The Eighty Five Percent Rule for optimal learning*, Nature Communications 10, 4646. [doi:10.1038/s41467-019-12552-4](https://doi.org/10.1038/s41467-019-12552-4) | For gradient-descent learners on binary classification, the training error rate that maximises learning speed is about 15.87%, so roughly 85% accuracy. | Mathematical result, confirmed in simulations and models. Not tested on human arithmetic. |
| Klinkenberg, Straatemeier & van der Maas (2011), *Computer adaptive practice of Maths ability using a new item response model for on the fly ability and difficulty estimation*, Computers & Education 57(2), 1813–1824. [doi:10.1016/j.compedu.2011.02.003](https://doi.org/10.1016/j.compedu.2011.02.003) | **Math Garden.** Uses Elo-style updates of person ability and item difficulty with a scoring rule that rewards fast correct answers and penalises fast wrong ones. Targeting items at about 75% success worked well in large-scale use. | Large-scale applied system; validated against standard tests. |
| Maris & van der Maas (2012), *Speed-accuracy response models: Scoring rules based on response time and accuracy*, Psychometrika 77(4), 615–633. [doi:10.1007/s11336-012-9288-y](https://doi.org/10.1007/s11336-012-9288-y) | **Formal basis for the "high speed, high stakes" (SRT) scoring rule.** The score is (2·correct − 1)·(deadline − time). Under the model, the expected score as a function of ability minus difficulty is the Langevin-type function coth(x) − 1/x. | Psychometric theory. |
| Pelánek (2016), *Applications of the Elo rating system in adaptive educational systems*, Computers & Education 98, 169–179. [doi:10.1016/j.compedu.2016.03.017](https://doi.org/10.1016/j.compedu.2016.03.017) | Elo is simple, robust and competitive with more complex models for adaptive practice. An uncertainty-dependent K factor helps. | Review with empirical comparisons. |

**Implications for the app.** This is the core of the engine:

- Each skill has an **Elo ability rating**, updated with the **SRT score** from Maris & van der Maas. Speed and accuracy are therefore combined in a principled way, without inventing a formula.
- The K factor decreases with the number of observations, following Pelánek.
- Items are chosen so that the expected success rate is about 75–85%, depending on the session type. The 85% figure is an **extrapolation** from a model result. Math Garden's ~75% is closer to applied evidence, so the app uses ~80% as its default. A pure speed session targets higher, about 90%.

### A9. Speed–accuracy trade-off, response-time statistics and fatigue

| Source | Finding | Evidence |
|---|---|---|
| Heitz (2014), *The speed-accuracy tradeoff: history, physiology, methodology, and behavior*, Frontiers in Neuroscience 8, 150. [doi:10.3389/fnins.2014.00150](https://doi.org/10.3389/fnins.2014.00150) | People trade accuracy for speed in a controllable way. Comparing response times without regard to accuracy, or the reverse, is misleading. | Review; strong. |
| Ratcliff (1993), *Methods for dealing with reaction time outliers*, Psychological Bulletin 114(3), 510–532. [doi:10.1037/0033-2909.114.3.510](https://doi.org/10.1037/0033-2909.114.3.510) | Response-time distributions are right-skewed. Means are distorted by outliers, so medians or cut-offs are more robust, but each choice has trade-offs. | Simulation study; strong. |
| Boksem & Tops (2008), *Mental fatigue: Costs and benefits*, Brain Research Reviews 59(1), 125–139. [doi:10.1016/j.brainresrev.2008.07.001](https://doi.org/10.1016/j.brainresrev.2008.07.001) | Mental fatigue appears as reduced effort and motivation, with slower and more variable responses and more errors on sustained tasks. | Review. |

**Implications for the app:**

- **Response times are summarised by median and IQR**, never by the mean alone. The mean is still shown on the analytics page, labelled as such.
- Speed is always reported **next to accuracy**. Skill status combines both, and the "accurate but slow" and "fast but inaccurate" profiles are kept distinct.
- Measurements above 30 s, or ones interrupted by backgrounding, are flagged **unreliable** and excluded from timing statistics (Ratcliff).
- **Fatigue check:** if the last third of a session is much slower and less accurate than the first third, the session is flagged as "possible fatigue" and its observations get **half weight** in skill updates. A decline must also persist over at least 2 sessions before the engine calls a skill "deteriorated". This is a **heuristic** (H3).

### A10. Basic-fact fluency interventions

| Source | Finding | Evidence |
|---|---|---|
| Codding, Burns & Lukito (2011), *Meta-analysis of mathematic basic-fact fluency interventions: A component analysis*, Learning Disabilities Research & Practice 26(1), 36–47. [doi:10.1111/j.1540-5826.2010.00323.x](https://doi.org/10.1111/j.1540-5826.2010.00323.x) | Fact-fluency interventions using drill and practice, often with modelling and self-management, gave large effects. | Meta-analysis (mostly school-age students with difficulties). |
| Fuchs et al. (2013), *Effects of first-grade number knowledge tutoring with contrasting forms of practice*, J. Educational Psychology 105(1), 58–77. [doi:10.1037/a0030127](https://doi.org/10.1037/a0030127) | Speeded practice improved arithmetic fluency more than non-speeded practice in some conditions. | Randomised (first graders). |

**Implications for the app.** Timed drills are a reasonable tool for fluency, which supports Zetamac's format itself. The populations studied (children, students with learning difficulties) differ from the likely user, so the size of the benefit for adults is unknown.

### A11. Hypotheses the app must test, not assume

| # | Hypothesis | How the app checks it |
|---|---|---|
| H1 | Expanding review intervals (1→2→4→8… days) keep mastered skills from decaying. | The skill history shows rating and median before and after each review gap. "Deteriorated" skills are surfaced. |
| H2 | Targeting weak skills improves overall Benchmark scores more than plain repeated play. | The **Benchmark** mode uses fixed rules, so its scores are comparable over time. Reports compare benchmarks; they do not credit training for the change. |
| H3 | The fatigue heuristic separates a bad day from a real decline. | Flagged sessions are listed, so the user can judge. Deterioration requires at least 2 sessions. |
| H4 | An 80% target success rate is a good default for weakness practice. | The target is a setting that the user can change. |
| H5 | Counting effective practice days as 1 − e^(−answers/150) predicts progress better than counting answers. | "Where you should be" uses it. If heavy days regularly beat the prediction, the formula is wrong. |
| H6 | Follow-ups, pace targets and methods beat plain Normal games. | Not yet. It needs people practising both ways for the same time, scored by plain Normal games (`docs/TESTING.md`). Checkpoints against the forecast show whether the forecast is right, not whether the coach helped, and simulation cannot settle it (`ADAPTIVE_ENGINE.md` §6.5). |
| H7 | A wrong last digit on a neighbouring key that is put right within about a second is a typo, not a mistake. | From any history. Compare digits one apart that touch on the pad (4 and 5, 8 and 9) with digits one apart that do not (3 and 4, 6 and 7). If only counting slips were behind them, both would be equally common and take equally long to put right. |
| H8 | After a miss, another problem of the type teaches more than the same one again. | Not yet. It would take following half of the misses, picked at random, with the same problem, and comparing how those types go on later days. |

### A12. Added in version 1.1: forecasting, goals, spacing within a day

**How these were read.** Citations were checked on Crossref. The findings come from abstracts and published summaries, because the build environment cannot open publisher sites. Treat details as provisional.

| Source | Finding | Evidence |
|---|---|---|
| Heathcote, Brown & Mewhort (2000), *The power law repealed: The case for an exponential law of practice*, Psychonomic Bulletin & Review 7(2), 185–207. [doi:10.3758/BF03212979](https://doi.org/10.3758/BF03212979) | Across 7,910 learning series from 475 people, individual curves fit an exponential better than a power function. Averaging over people is what makes curves look like power laws. | Re-analysis of 40 data sets; strong. |
| Donner & Hardy (2015), *Piecewise power laws in individual learning curves*, Psychonomic Bulletin & Review 22(5), 1308–1319. [doi:10.3758/s13423-015-0811-x](https://doi.org/10.3758/s13423-015-0811-x) | 25,280 individual curves were best described as smooth or with 1 to 3 breaks: gradual gains within a strategy, then a jump when the strategy changes. | Large observational data set. |
| Schutte et al. (2015), *A comparative analysis of massed vs. distributed practice on basic math fact fluency growth rates*, J. of School Psychology 53, 149–159. [doi:10.1016/j.jsp.2014.12.003](https://doi.org/10.1016/j.jsp.2014.12.003) | The same 4 minutes a day gave faster fluency growth when split into two or four sittings than in one. | Experimental (third graders, about 3 weeks). |
| Rawson & Dunlosky (2022), *Successive relearning: An underexplored but potent technique for obtaining and maintaining knowledge*, Current Directions in Psychological Science 31(4), 362–368. [doi:10.1177/09637214221100484](https://doi.org/10.1177/09637214221100484) | Retrieving to a criterion, then again on several later days, gives durable learning. | Review; mostly verbal material. |
| Jazbutis et al. (2023), *Distributed practice and time pressure interact to affect learning and retention of arithmetic facts*, J. of Numerical Cognition 9(2), 302–326. [doi:10.5964/jnc.7721](https://doi.org/10.5964/jnc.7721) | Adults learning new times tables answered faster after time-pressured practice **only when they practised daily or every other day**. Untimed practice helped related, unpractised facts. | Experimental (adults, arithmetic). |
| McNeil et al. (2025), *What the science of learning teaches us about arithmetic fluency*, Psychological Science in the Public Interest 26(1), 10–57. [doi:10.1177/15291006241287726](https://doi.org/10.1177/15291006241287726) | Recommends teaching strategies explicitly, structured retrieval practice, and timed practice only once accuracy is there. | Review (children). |
| Locke & Latham (2002), *Building a practically useful theory of goal setting and task motivation*, American Psychologist 57(9), 705–717. [doi:10.1037/0003-066X.57.9.705](https://doi.org/10.1037/0003-066X.57.9.705) | Specific, challenging goals improve performance more than "do your best". | Review of 35 years of studies. |
| Payne et al. (2024), *Variations on a classwide math fact intervention: The role of set size and goal setting with explicit timing*, Preventing School Failure 69(2), 118–127. [doi:10.1080/1045988X.2024.2361870](https://doi.org/10.1080/1045988X.2024.2361870) | Adding goals to timed multiplication practice improved it further. | Experimental (third graders). |
| Jansen et al. (2013), *The influence of experiencing success in math on math anxiety, perceived math competence, and math performance*, Learning and Individual Differences 24, 190–197. [doi:10.1016/j.lindif.2012.12.014](https://doi.org/10.1016/j.lindif.2012.12.014) | Higher preset success rates in Math Garden led to more practice and larger gains. | Experimental (207 children). |

**Implications for the app:**

- **The forecast is an exponential** fitted to one person, shown as a range.
- **A flat stretch triggers a change of method,** not more of the same (Donner & Hardy).
- **Practice is counted in days, with diminishing returns within a day.** After about 250 answers the app says the day is done.
- **Pace pressure is on by default, but only in timed sessions, and only while accuracy holds** (Jazbutis, McNeil).
- **Missed × and ÷ problems return on later days** (Rawson & Dunlosky). Within the session they did too until version 1.9.1 (see A13).
- **Weekly goals are specific and moderately hard:** about an even chance.

**Typical Zetamac gains.** The only figures found were from interview-preparation sites and forum posts, for example 15 to 20 points in three to six weeks of daily practice. No controlled study turned up. They set the centre of the τ prior, with a wide spread because they are weak evidence.

**From Ultra Tuition,** an AI tutoring app, three ideas mentioned in its public release notes: separate Learn and Practise modes, attempting before being helped, and help that arrives while the question stays open. The notes do not say how it adapts, so nothing else here is based on it.

### A13. Added in version 1.10: the same problem or the same type, and why an answer was wrong

**How these were read.** Citations were checked on Crossref. For the last two the whole abstract was read there. For the first, only passages of the abstract that a search engine quoted.

| Source | Finding | Evidence |
|---|---|---|
| Rickard, Lau & Pashler (2008), *Spacing and the transition from calculation to retrieval*, Psychonomic Bulletin & Review 15(3), 656–661. [doi:10.3758/PBR.15.3.656](https://doi.org/10.3758/PBR.15.3.656) | When arithmetic problems came round sooner, people answered faster and remembered more answers **during practice**. In a test days later "the pattern reversed". | Experimental, and close to the question here. |
| Butowska-Buczyńska et al. (2024), *The role of variable retrieval in effective learning*, PNAS 121(44), e2413511121. [doi:10.1073/pnas.2413511121](https://doi.org/10.1073/pnas.2413511121) | Practising with varied cues led to better learning than with the same cue, at once and a day later. The learners themselves believed the opposite. | Seven experiments; foreign vocabulary, not arithmetic. |
| Sleeman et al. (1989), *Studies of diagnosis and remediation with high school algebra students*, Cognitive Science 13(4), 551–568. [doi:10.1207/s15516709cog1304_3](https://doi.org/10.1207/s15516709cog1304_3) | Teaching aimed at each student's own error was "not clearly more effective" than teaching the right method again. | Three studies; school algebra. |

**Implications for the app:**

- **A miss is followed by another problem of the type, not by the same one seconds later.** Gains on one exact problem are mostly gains on that problem (A1), and an exact + or − problem hardly ever comes up again in a Normal game. For × and ÷ exact problems are still worth learning, but spaced over days.
- **The app does not try to explain mistakes.** It tells typos apart, because those call for no practice at all. Beyond that, what to practise would be the same whatever the cause.

---

## Part B — Technical research (iOS PWA)

These platform facts come from Apple and WebKit documentation, release notes and MDN, as known when this was written. They were **not** re-fetched from inside this build environment, whose network allows only package and code hosts. The design avoids depending on any capability that is uncertain.

| Topic | What holds on iOS / iPadOS Safari | Design decision |
|---|---|---|
| **Installation** | No install prompt API (`beforeinstallprompt` is Chromium-only). Users install with **Share → Add to Home Screen**; since iOS 16.4, other browsers can do it too. The manifest `display: standalone` gives an app-like window; `apple-touch-icon` supplies the icon. | Ship the manifest and Apple meta tags. A "How to install" card appears in Settings when not running standalone (`navigator.standalone` or the `display-mode` media query). |
| **Service worker** | Supported since iOS 11.3, with the Cache API. A worker can be evicted when idle; it does not run in the background. **Background Sync and Periodic Background Sync are not supported.** | The app is local-first and needs no sync. The worker precaches the whole shell (cache-first) so it starts offline. |
| **Storage** | Home Screen web apps get **their own storage, separate from Safari's**, so data in a Safari tab does not appear in the installed app. WebKit's 7-day cap on script-writable storage for sites without user interaction does not apply to Home Screen apps. Safari 17 introduced larger origin quotas and `navigator.storage.persist()`. | IndexedDB is the store. Request `persist()` on first launch. **JSON export/import** is the official backup and the way to move data between Safari and the installed app. Settings explains this. |
| **IndexedDB** | Reliable in current WebKit. Historically, some versions had bugs that a first open after an update could trigger. Transactions auto-commit when the event loop is idle. | A tiny promise wrapper, not a library. One write transaction per completed question batch, plus a final write at game end. Data writes use `put` (idempotent ids) so a retry cannot duplicate. |
| **Updates** | A browser checks the worker script on navigation, at most every 24 h by default. In a standalone app, "navigation" happens on cold launch. | The worker has a build-hash version. The new worker waits; the app shows "Update ready — tap to reload", which posts `SKIP_WAITING`. It never reloads during a game. |
| **Keyboard** | `inputmode="numeric"` shows the iPhone number pad, the one in the reference screenshot. **That pad has no minus key and no return key.** `focus()` opens the keyboard **only inside a user gesture handler**. Inputs with `font-size` below 16 px trigger auto-zoom. The `interactive-widget` viewport key is Chromium-only. | The answer **auto-submits** when the typed value is correct (the Zetamac behaviour), so no return key is needed. A small **±** key next to the field toggles the sign when negative answers are possible. The game screen is created and focused synchronously inside the Start tap. Font-size is at least 16 px. Layout follows `visualViewport`. Tapping anywhere in the game re-focuses the field. |
| **Scrolling** | When the keyboard opens, iOS scrolls or pans the layout viewport to keep the focused field visible. Rubber-band scrolling can move fixed elements. | During a game the screen is `position: fixed` and sized to `visualViewport.height`, with `overscroll-behavior: none`. `touchmove` is blocked on the game screen. |
| **Timing** | `performance.now()` is monotonic, but WebKit coarsens it to about 1 ms. That is ample for responses measured in hundreds of milliseconds. Timers and `requestAnimationFrame` stop while the page is hidden. Wall clock (`Date.now`) can jump. | Response time = `performance.now()` at submit − at the first painted frame after the question was set (measured with `requestAnimationFrame`). A `visibilitychange` to hidden **pauses** the game, marks the active question unreliable, and marks the session interrupted. Countdown is based on a monotonic deadline, not on accumulating ticks. |
| **Performance** | Mobile Safari is fast with plain DOM and small bundles. Re-rendering large trees per keystroke is the usual source of lag. | No UI framework. The game loop touches four text nodes per question, and analytics code is loaded only on its tab (dynamic import). |

### Technology decision

The options considered were React, Svelte or Preact with Workbox, against plain TypeScript with a hand-written service worker.

**Chosen:** plain **TypeScript + Vite**, with no runtime dependencies at all. The parts are:
- a hand-written service worker, whose precache list is generated at build time;
- a small IndexedDB wrapper;
- hand-drawn SVG charts.

**Why:**
1. **The game screen has four dynamic values.** A framework would add runtime work and kilobytes to the most latency-sensitive path for no gain.
2. **The total app is small** (about 6 screens), so the maintenance cost of plain DOM views is low.
3. **No runtime dependencies** means nothing to keep up to date for security, and the app keeps working for years as static files on any host.
4. **Workbox was trialled and dropped.** Via vite-plugin-pwa it pulled in build-time packages with open advisories. The plain worker is about 60 lines and fully auditable.

**Dev-time tools only:** Vite, TypeScript, Vitest and fake-indexeddb for unit tests, and Playwright for end-to-end and offline tests.

**Hosting:** the output is static files, so any static host works: Netlify, Cloudflare Pages, or GitHub Pages (Pages needs a public repo or a paid plan for a private one). See `README.md`.
