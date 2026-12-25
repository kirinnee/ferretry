/**
 * The machine itself refuses a start ("The machine is overloaded; try again in a few minutes.", machine-start-hold.ts), through the REAL adapter:
 * the lead hears that sentence once, every look tries again, it goes on by itself, and only 45 observed minutes make the round missed.
 */
import { expect, test } from 'bun:test';
import { ferretsAdapter } from '../../daemon/lib/rounds/adapters.ts';
import { ROUND_WAITS } from '../../daemon/lib/rounds/round-waits.ts';
import { rig } from '../support/rounds-rig.ts';

const BUSY = 'The machine is overloaded; try again in a few minutes.';

/** Ferrets as it answers a loop's start: `state.error` while the computer is held (nothing is started), the ferret once it is calm. */
async function held(
  error: { code: string; reason: string } | undefined = { code: 'runner_unavailable', reason: BUSY },
) {
  const state: { error: { code: string; reason: string } | undefined; asked: number } = { error, asked: 0 };
  const r = await rig(undefined, fakes => {
    const start = ferretsAdapter(
      {
        start: async () => {
          state.asked += 1;
          if (state.error !== undefined) return { ok: false, error: state.error };
          fakes.standings.set('fy-builder-1', 'live');
          return { ok: true, value: 'fy-builder-1' };
        },
      } as never,
      () => fakes.now,
    ).start;
    fakes.ferrets = { ...fakes.ferrets, start };
  });
  const minutes = async (many: number): Promise<void> => {
    for (let look = 0; look < many * 2; look += 1) {
      r.fakes.advance(30_000);
      await r.ticks(1);
    }
  };
  const lead = (): string[] => r.fakes.sent.filter(each => each.ferret === 'fy-lead').map(each => each.message);
  await r.ticks(2);
  return { r, state, minutes, lead };
}

test('told once in plain words, tried on every look, and it goes on when the computer is calm', async () => {
  const { r, state, minutes, lead } = await held();
  expect(state.asked).toBe(1);
  expect(lead()).toHaveLength(1);
  expect(lead()[0]).toContain('waits: this computer is too busy');
  expect(lead()[0]).toContain('It starts by itself, and you are told.');
  expect(lead()[0]).toMatch(ROUND_WAITS['start-refused'].words);
  await minutes(40);
  expect(state.asked).toBe(81);
  expect(lead()).toHaveLength(1);
  expect((await r.round())?.missed).toBeFalsy();
  state.error = undefined;
  await r.ticks(1);
  expect(state.asked).toBe(82);
  await minutes(3);
  expect(state.asked).toBe(82); // it runs: nothing is started a second time
  expect((await r.round())?.n).toBe(1);
  expect((await r.round())?.missed).toBeFalsy();
  // told once when it waited, once when it started: never again
  expect(lead()).toHaveLength(2);
  expect(lead()[1]).toContain('the builder has started');
});

test('a busy computer is never a missed round: 46 minutes of it = one stuck run (the run says why, the owner gets one item), nothing missed', async () => {
  const { r, minutes } = await held();
  await minutes(46);
  expect((await r.round(1))?.missed).toBeFalsy();
  expect((await r.run())?.reason ?? '').toMatch(/^Waiting since .*too busy to start another ferret/u);
  const stuck = r.runner.stuckRuns().stuck;
  expect(stuck).toHaveLength(1);
  expect(stuck[0]).toMatchObject({ task: 'F12', kind: 'busy', cause: 'load' });
});

test('a full disk through the real adapter is named, and it is not a missed round either', async () => {
  const { r, minutes } = await held({
    code: 'runner_unavailable',
    reason: 'The disk is nearly full; try again in a few minutes.',
  });
  await minutes(46);
  expect((await r.round(1))?.missed).toBeFalsy();
  expect((await r.run())?.reason ?? '').toContain('Free some space');
});

test('another refusal before it does not keep it silent: the lead hears the machine’s sentence too', async () => {
  const { state, minutes, lead } = await held({ code: 'login_unavailable', reason: 'the login is not available' });
  expect(lead()).toHaveLength(1);
  state.error = { code: 'runner_unavailable', reason: BUSY };
  await minutes(2);
  expect(lead().filter(message => message.includes('waits: this computer is too busy'))).toHaveLength(1);
});

test('three minutes overloaded and then ONE look at a harness that is being updated: not missed; it is missed after its own time', async () => {
  const { r, state, minutes } = await held();
  await minutes(3);
  state.error = { code: 'harness_not_installed', reason: 'no harness codex is installed on this machine' };
  await r.ticks(1);
  expect((await r.round(1))?.missed).toBeFalsy();
  await minutes(3);
  expect((await r.round(1))?.missed).toBe(true);
});
