import { describe, expect, test } from 'bun:test';
import { rig } from '../support/rounds-rig.ts';

const BUSY = 'The machine is overloaded; try again in a few minutes.';
const DISK = 'The disk is nearly full; try again in a few minutes.';

/** A rig whose start is refused with `refusal` until the test lifts it; `minutes` lets observed time pass look by look. */
async function held(refusal: string | undefined) {
  const r = await rig(undefined, fakes => {
    fakes.startRefusal = refusal;
  });
  const minutes = async (many: number): Promise<void> => {
    for (let look = 0; look < many * 2; look += 1) {
      r.fakes.advance(30_000);
      await r.ticks(1);
    }
  };
  const lead = (): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
  await r.ticks(2);
  return { r, minutes, lead };
}

describe('a computer with no room: a wait, never a missed round', () => {
  test('the lead is told once that it waits and once that it started; the run says why after five minutes; waiting uses up nothing', async () => {
    const { r, minutes, lead } = await held(BUSY);
    expect(lead().filter(message => message.includes('waits: this computer is too busy'))).toHaveLength(1);
    expect(lead()[0]).toContain('It starts by itself, and you are told.');
    await minutes(46);
    expect((await r.round(1))?.missed).toBeFalsy();
    expect((await r.run())?.reason ?? '').toMatch(/^Waiting since .*too busy to start another ferret/u);
    const stuck = r.runner.stuckRuns().stuck;
    expect(stuck).toHaveLength(1);
    expect(stuck[0]).toMatchObject({ task: 'F12', kind: 'busy', cause: 'load' });
    expect(lead().filter(message => message.includes('waits:'))).toHaveLength(1);
    r.fakes.startRefusal = undefined;
    await r.ticks(2);
    expect(lead().filter(message => message.includes('has started'))).toHaveLength(1);
    await r.ticks(3);
    expect(lead().filter(message => message.includes('has started'))).toHaveLength(1);
    expect((await r.run())?.reason ?? null).toBeNull();
  });

  test('a full disk is named and says to free space', async () => {
    const { r, minutes } = await held(DISK);
    await minutes(6);
    expect((await r.round(1))?.missed).toBeFalsy();
    expect((await r.run())?.reason ?? '').toContain('Free some space');
  });

  test('a refusal of another kind is told as it is and takes the busy line away', async () => {
    const { r, minutes, lead } = await held(BUSY);
    await minutes(6);
    r.fakes.startRefusal = 'the login of this runtime has ended';
    await r.ticks(1);
    expect(lead().some(message => message.includes('could not start: the login of this runtime has ended'))).toBe(true);
    expect((await r.run())?.reason ?? null).toBeNull();
  });
});
