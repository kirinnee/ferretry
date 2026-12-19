/**
 * Word error rate: (substitutions + deletions + insertions) / reference words, after both sides are normalised the same way
 * (lower case, punctuation dropped, hyphens and slashes split, "." between letters read as "dot"). Casing and punctuation are
 * NOT counted: Parakeet v3 writes both itself, and the ferret reads either.
 */
export function words(text: string): string[] {
  return text
    .toLowerCase()
    .replace(/(\p{L})\.(\p{L})/gu, '$1 dot $2')
    .replace(/[-/_]/g, ' ')
    .replace(/[^\p{L}\p{N}' ]+/gu, ' ')
    .replace(/'(?!\p{L})/gu, ' ')
    .split(/\s+/)
    .filter(word => word.length > 0);
}

export interface Score {
  readonly ref: number;
  readonly sub: number;
  readonly del: number;
  readonly ins: number;
  readonly wer: number;
}

export function score(reference: string, hypothesis: string): Score {
  const r = words(reference);
  const h = words(hypothesis);
  // Levenshtein over words, keeping the operation counts of the cheapest path.
  type Cell = { cost: number; sub: number; del: number; ins: number };
  let row: Cell[] = Array.from({ length: h.length + 1 }, (_, j) => ({ cost: j, sub: 0, del: 0, ins: j }));
  for (let i = 1; i <= r.length; i += 1) {
    const next: Cell[] = [{ cost: i, sub: 0, del: i, ins: 0 }];
    for (let j = 1; j <= h.length; j += 1) {
      const diag = row[j - 1] as Cell;
      const up = row[j] as Cell;
      const left = next[j - 1] as Cell;
      const same = r[i - 1] === h[j - 1];
      const options: Cell[] = [
        { ...diag, cost: diag.cost + (same ? 0 : 1), sub: diag.sub + (same ? 0 : 1) },
        { ...up, cost: up.cost + 1, del: up.del + 1 },
        { ...left, cost: left.cost + 1, ins: left.ins + 1 },
      ];
      next.push(options.reduce((best, option) => (option.cost < best.cost ? option : best)));
    }
    row = next;
  }
  const end = row[h.length] as Cell;
  return { ref: r.length, sub: end.sub, del: end.del, ins: end.ins, wer: r.length === 0 ? 0 : end.cost / r.length };
}

/** Pooled WER over several clips: total errors over total reference words. */
export function pooled(scores: readonly Score[]): number {
  const ref = scores.reduce((sum, s) => sum + s.ref, 0);
  const errors = scores.reduce((sum, s) => sum + s.sub + s.del + s.ins, 0);
  return ref === 0 ? 0 : errors / ref;
}

export const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;

if (import.meta.main) {
  const check = (a: string, b: string, want: number): void => {
    const got = score(a, b).wer;
    if (Math.abs(got - want) > 1e-9) throw new Error(`wer("${a}","${b}") = ${String(got)}, want ${String(want)}`);
  };
  check('Open session.ts now.', 'open session dot ts now', 0);
  check('a b c d', 'a x c d', 0.25);
  check('a b c d', 'a c d', 0.25);
  check('a b c d', 'a b c d e', 0.25);
  check("Don't stop", 'dont stop', 0.5);
  console.log('wer self-check: ok');
}
