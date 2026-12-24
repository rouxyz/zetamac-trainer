// A small "type the jumbled letters" check for sign-up. The letters are drawn as
// loose pen strokes in one shuffled path, never as text, so a script cannot simply
// read them out of the image. It stops casual bots; rate limits and the account cap
// in accounts.ts do the rest.

/** No F or R: with a stray line across them they pass for E and P. */
const CONSONANTS = "CHJKLMNPTWXY";
const VOWELS = "AEU";

type Point = [number, number];
/** Pen strokes on a 4 × 6 grid, y downwards. */
const GLYPHS: Record<string, Point[][]> = {
	A: [[[0, 6], [2, 0], [4, 6]], [[0.8, 3.8], [3.2, 3.8]]],
	C: [[[4, 1], [3, 0.1], [1.2, 0.1], [0.1, 1.6], [0.1, 4.4], [1.2, 5.9], [3, 5.9], [4, 5]]],
	E: [[[4, 0], [0, 0], [0, 6], [4, 6]], [[0, 3], [3, 3]]],
	H: [[[0, 0], [0, 6]], [[4, 0], [4, 6]], [[0, 3], [4, 3]]],
	J: [[[1.4, 0], [4, 0]], [[3, 0], [3, 4.6], [2.2, 5.9], [0.9, 5.9], [0.1, 4.7]]],
	K: [[[0, 0], [0, 6]], [[4, 0], [0, 3.4]], [[1.3, 2.4], [4, 6]]],
	L: [[[0, 0], [0, 6], [3.8, 6]]],
	M: [[[0, 6], [0.3, 0], [2, 3.6], [3.7, 0], [4, 6]]],
	N: [[[0, 6], [0, 0], [4, 6], [4, 0]]],
	P: [[[0, 6], [0, 0], [2.8, 0], [4, 0.9], [4, 2.3], [2.8, 3.2], [0, 3.2]]],
	T: [[[0, 0], [4, 0]], [[2, 0], [2, 6]]],
	U: [[[0, 0], [0, 4.2], [0.9, 5.7], [2, 6], [3.1, 5.7], [4, 4.2], [4, 0]]],
	W: [[[0, 0], [0.9, 6], [2, 2.2], [3.1, 6], [4, 0]]],
	X: [[[0, 0], [4, 6]], [[4, 0], [0, 6]]],
	Y: [[[0, 0], [2, 3], [4, 0]], [[2, 3], [2, 6]]],
};

/** Uniform random number in [0, 1) from the platform's secure generator. */
const rand = () => crypto.getRandomValues(new Uint32Array(1))[0] / 2 ** 32;
const between = (lo: number, hi: number) => lo + rand() * (hi - lo);
const pick = (s: string) => s[Math.floor(rand() * s.length)];

/** Six letters that read like a word, such as MUKAPE. */
export function captchaWord(): string {
	return Array.from({ length: 3 }, () => pick(CONSONANTS) + pick(VOWELS)).join("");
}

export function captchaSvg(word: string): string {
	const strokes: string[] = [];
	const add = (ps: Point[]) => {
		// Split each line and nudge the joints, so no two drawings of a letter match.
		const out: Point[] = [ps[0]];
		for (let i = 1; i < ps.length; i++) {
			const [a, b] = [ps[i - 1], ps[i]];
			out.push([(a[0] + b[0]) / 2 + between(-1.3, 1.3), (a[1] + b[1]) / 2 + between(-1.3, 1.3)], b);
		}
		strokes.push(out.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(""));
	};
	[...word].forEach((ch, i) => {
		const size = between(5.4, 7);
		const turn = between(-0.3, 0.3);
		const lean = between(-0.2, 0.2);
		const cx = 24 + i * 38.5 + between(-3, 3);
		const cy = 40 + between(-8, 8);
		for (const s of GLYPHS[ch])
			add(
				s.map(([gx, gy]): Point => {
					const x = (gx - 2) * size - lean * (gy - 3) * size;
					const y = (gy - 3) * size;
					return [cx + x * Math.cos(turn) - y * Math.sin(turn), cy + x * Math.sin(turn) + y * Math.cos(turn)];
				}),
			);
	});
	// One stray line and a few specks: enough to confuse simple scripts, still easy for a person.
	add([[between(0, 30), between(14, 66)], [between(80, 160), between(14, 66)], [between(210, 240), between(14, 66)]]);
	for (let i = 0; i < 9; i++) {
		const [x, y] = [between(6, 234), between(6, 74)];
		add([[x, y], [x + between(-5, 5), y + between(-5, 5)]]);
	}
	// Shuffle, so the order of strokes gives nothing away.
	for (let i = strokes.length - 1; i > 0; i--) {
		const j = Math.floor(rand() * (i + 1));
		[strokes[i], strokes[j]] = [strokes[j], strokes[i]];
	}
	return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 240 80" width="240" height="80"><path d="${strokes.join("")}" fill="none" stroke="#8e8e93" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
}
