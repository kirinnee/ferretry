import { expect, test } from 'bun:test';
import type { TimeKind } from '../../../contract/index.ts';
import { foldLane, newestOf, refoldLane, type Span } from '../../../daemon/lib/time/spans.ts';
import { seeded } from './old/random.ts';

const KINDS = ['model', 'command', 'build', 'ci', 'sleep', 'ferret', 'you', 'idle', 'none'] as TimeKind[];
const WAITING = new Set(['ci', 'sleep', 'ferret', 'you', 'idle', 'none']);

function story(random: () => number, length: number): Span[] {
  const spans: Span[] = [];
  let at = 1_700_000_000_000;
  for (let n = 0; n < length; n += 1) {
    const kind = KINDS[Math.floor(random() * KINDS.length)] as TimeKind;
    const roll = random();
    const ms =
      roll < 0.5
        ? 1 + Math.floor(random() * 50)
        : roll < 0.9
          ? 1 + Math.floor(random() * 5_000)
          : 1 + Math.floor(random() * 3_000_000);
    spans.push({
      kind,
      waiting: WAITING.has(kind) ? true : random() < 0.1,
      from: at,
      to: at + ms,
      ...(random() < 0.5 ? { id: `c:${String(n)}` } : {}),
      ...(random() < 0.05 ? { failed: true as const } : {}),
    });
    at += ms;
  }
  return spans;
}

test('the newest span grows: the replay is the full fold, or says it cannot be', () => {
  const random = seeded(77);
  let replayed = 0;
  let refolded = 0;
  const hits = new Map<number, number>();
  for (let n = 0; n < 600; n += 1) {
    const length = n % 9 === 0 ? 5_000 + Math.floor(random() * 1_000) : 20 + Math.floor(random() * 1_500);
    const cap = [2, 40, 75, 176, 300][Math.floor(random() * 5)] as number;
    const spans = story(random, length);
    const end = spans.at(-1) as Span;
    const memo = foldLane(spans, cap) as NonNullable<ReturnType<typeof foldLane>>;
    for (const grow of [0, 1, 1_000, 600_000, 86_400_000, 40 * 86_400_000, -1]) {
      const next: Span = { ...end, to: Math.max(end.from + 1, end.to + grow) };
      const input = [...spans.slice(0, -1), next];
      const again = refoldLane(memo, newestOf(input));
      if (again === undefined) refolded += 1;
      else {
        replayed += 1;
        hits.set(grow, (hits.get(grow) ?? 0) + 1);
        expect(JSON.stringify(again.spans)).toBe(JSON.stringify(foldLane(input, cap)?.spans));
        // a lane that was replayed is replayed again from the same rounds
        const later = [...spans.slice(0, -1), { ...next, to: next.to + 1_000 }];
        const twice = refoldLane(again, newestOf(later));
        if (twice !== undefined) expect(JSON.stringify(twice.spans)).toBe(JSON.stringify(foldLane(later, cap)?.spans));
      }
    }
  }

  console.log(
    `REPLAY replayed ${String(replayed)} refolded ${String(refolded)} by growth ${JSON.stringify([...hits])}`,
  );
  expect(replayed).toBeGreaterThan(0);
});
