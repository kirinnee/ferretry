import { describe, expect, test } from 'bun:test';
import { encodeInterruptedFrame } from '../../../contract/index.ts';
import { onClaimFrame } from '../../../daemon/lib/stream/claim.ts';
import type { Deliverer } from '../../../daemon/lib/stream/deliver.ts';
import type { SpeakerGate } from '../../../daemon/lib/stream/speaker-gate.ts';

/** Review round 5: the machine believes the page's "I interrupted turn N" only for the voice turn that is open or the one just before it. */
function offer(turn: number, current: number): { readonly taken: boolean; readonly believed: number[] } {
  const believed: number[] = [];
  const deliverer = {
    sendNow: { interrupts: { pageInterrupted: (n: number) => believed.push(n) } },
  } as unknown as Deliverer;
  const taken = onClaimFrame(encodeInterruptedFrame({ t: 'interrupted', turn }), {} as SpeakerGate, deliverer, current);
  return { taken, believed };
}

describe('an interrupted report names which turn?', () => {
  test.each([
    ['the current turn', 7, 7, [7]],
    ['the turn just finished (the next one opened a round trip ago)', 6, 7, [6]],
    ['a stale turn', 3, 7, []],
    ['a future turn', 8, 7, []],
  ] as const)('%s', (_name, turn, current, believed) => {
    const r = offer(turn, current);
    expect(r.taken).toBe(true); // always taken as the frame it is, never passed on as a reply line
    expect(r.believed).toEqual([...believed]);
  });
});
