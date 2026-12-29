import { describe, expect, test } from 'bun:test';
import type { VoicePlace } from '@ferretry/plugin-terminals/contract';
import { hostPlace } from '../../../daemon/adapters/host-place.ts';

const SLICE = 'ferretry_fleet-voice.slice';
type Answer = { ok: true; value: VoicePlace } | { ok: false; error: string };

function asked(answers: (Answer | undefined)[]) {
  const said: unknown[] = [];
  const place = hostPlace(
    () => {
      const next = answers.shift();
      return next === undefined ? undefined : { voice: async () => next };
    },
    { info: (event: string, fields?: unknown) => void said.push([event, fields]) } as never,
  );
  return { place, said };
}
const open = (because: string): Answer => ({ ok: true, value: { kind: 'open', because } });

describe('where the voice host starts', () => {
  test('is the slice Terminals names', async () => {
    const { place, said } = asked([{ ok: true, value: { kind: 'slice', slice: SLICE, memoryMaxBytes: 1, cpus: 1 } }]);
    expect(await place()).toBe(SLICE);
    expect(said).toEqual([]);
  });

  test('is nowhere special without Terminals, and without a fence, and the log says each reason once', async () => {
    const { place, said } = asked([
      undefined,
      open('no user manager'),
      open('no user manager'),
      open('limits are switched off'),
    ]);
    for (let start = 0; start < 4; start += 1) expect(await place()).toBeUndefined();
    expect(said).toEqual([
      ['voice.host.unfenced', { because: 'no user manager' }],
      ['voice.host.unfenced', { because: 'limits are switched off' }],
    ]);
  });

  test("is refused in Terminals' own sentence", async () => {
    const { place } = asked([{ ok: false, error: 'limits are switched on in limits.yaml but cannot be applied: x' }]);
    await expect(place()).rejects.toThrow('limits are switched on in limits.yaml but cannot be applied: x');
  });
});
