import { describe, it } from 'bun:test';
import should from 'should';
import { type BuiltFirstPorts, BuiltFirstService } from '../../../daemon/lib/work/built-first-service.ts';
import type { RoundsHere } from '../../../daemon/lib/work/no-rounds.ts';
import { boardTask } from '../../support/board.ts';
import { triage } from './fixtures.ts';

/** What a tiny task that was not tiny is told about its plan (`tiny-service.ts` asks for it before the move). */
const service = (over: Partial<BuiltFirstPorts>) =>
  new BuiltFirstService({
    ferret: async () => ({ name: 'nova', folder: '/work/shop', helper: false }),
    standing: async () => ({ kind: 'none' }),
    hisPress: async () => undefined,
    rounds: async (): Promise<RoundsHere> => ({ kind: 'possible' }),
    roundStart: async (task: { id: string }, who: { folder: string }) =>
      `fy round start ${task.id} --folder ${who.folder}`,
    ...over,
  } as BuiltFirstPorts);
const task = boardTask({ id: 'F1' as never, work: { kind: 'make', stage: 'spec', triage: triage() } });

describe('the way to a plan for a change that was not tiny', () => {
  it('should be the numbered steps, with the rounds after the yes', async () => {
    const plan = await service({}).planWords(task);
    should(plan.rounds).be.true();
    should(plan.text).containEql('fy task spec F1 --file');
    should(plan.text).containEql('fy round start F1 --folder /work/shop');
    // A ferret nobody can name still gets the steps.
    should((await service({ ferret: async () => undefined }).planWords(task)).text).containEql('--folder <path>');
  });

  it('should speak of taking commits back only where it is known that a review can run', async () => {
    const change = { kind: 'read', commits: [], files: [], uncommitted: [], others: [] } as const;
    for (const here of [
      { kind: 'none', why: 'one-runtime', change },
      { kind: 'unknown', why: 'the runtimes are not up yet', later: true },
    ] as const satisfies readonly RoundsHere[])
      should((await service({ rounds: async () => here }).planWords(task)).rounds).be.false();
    const off = service({ standing: async () => ({ kind: 'off' }) });
    should(await off.roundsOf(task)).be.undefined();
    should((await off.planWords(task)).text).containEql('rounds are switched off');
  });
});
