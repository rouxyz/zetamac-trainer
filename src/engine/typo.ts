// Telling a slip of the finger from a mistake, so that the coach does not make people
// practise something they knew. It goes by what was typed and by how fast it was put right.
// Either alone would not do: a miscalculated digit is next to the right key by luck quite
// often, and a small miscalculation can be seen and put right at once.
//
// This is about what someone needs to practise. The time a typo took is still lost, so
// times, scores and the forecast count it like any other, and so does History.

import type { QuestionRecord } from "../core/types";

/** Column and row of 0 to 9 on a phone's number pad: 1 2 3, 4 5 6, 7 8 9, and 0 under the 8. */
const KEYS = [[1, 3], [0, 0], [1, 0], [2, 0], [0, 1], [1, 1], [2, 1], [0, 2], [1, 2], [2, 2]];
const beside = (x: string, y: string) => Math.abs(KEYS[+x][0] - KEYS[+y][0]) + Math.abs(KEYS[+x][1] - KEYS[+y][1]) === 1;

/** From the first key to the right answer: time to see the slip, delete and type again, and for every further digit (tunable). */
const FIX_MS = 950;
const DIGIT_MS = 250;
const furtherDigits = (answer: number) => String(Math.abs(answer)).length - 1;

/** What a slip of the finger makes of an answer: its last digit is the key next to the right one, or two neighbouring digits have changed places. */
function looksLikeSlip(answer: number, typed: number): boolean {
	const right = String(answer);
	const wrong = String(typed);
	if (right.length !== wrong.length) return false;
	const off = [...right].flatMap((digit, i) => (digit === wrong[i] ? [] : [i]));
	const [i, j] = off;
	// Further left, being one out is usually a carry gone wrong: that is a mistake.
	if (off.length === 1) return i === right.length - 1 && beside(right[i], wrong[i]);
	return off.length === 2 && j === i + 1 && right[i] === wrong[j] && right[j] === wrong[i];
}

type Answered = Pick<QuestionRecord, "answer" | "wrong" | "solved" | "reliable" | "firstTryCorrect" | "rtMs" | "firstInputMs">;

/** One wrong entry that looks like a slip, put right straight away. */
export function isTypo(q: Answered): boolean {
	if (!q.solved || !q.reliable || q.wrong.length !== 1 || q.rtMs === null || q.firstInputMs === null) return false;
	return q.rtMs - q.firstInputMs <= FIX_MS + DIGIT_MS * furtherDigits(q.answer) && looksLikeSlip(q.answer, q.wrong[0]);
}

/** Not known at the first try. */
export const isMiss = (q: Answered): boolean => !q.firstTryCorrect && !isTypo(q);

/** The same answer as it would have been without a typo, for judging whether the user knew it and was quick enough. */
export function withoutTypo(q: QuestionRecord): QuestionRecord {
	return isTypo(q) ? { ...q, wrong: [], firstTryCorrect: true, rtMs: q.firstInputMs! + DIGIT_MS * furtherDigits(q.answer) } : q;
}
