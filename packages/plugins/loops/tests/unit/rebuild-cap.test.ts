/**
 * The owner's cap on living loop ferrets (`concurrentRuns`, on the machine and in the project) holds in the new loop: it is counted before
 * every start and every wake, and a seat that finds it full waits with the words of today and uses up no round.
 */
import { describe, expect, it } from 'bun:test';
import { lookAfterTheLoops } from '../../daemon/lib/rounds/after-the-loops.ts';
import { act, rebuildRig, type RebuildRig } from '../support/rebuild-rig.ts';
import { facts } from '../support/rounds-facts.ts';

const MINUTE = 60_000;

/** What runs after the loops: it crosses off the seats of a finished run. */
const after = async (r: RebuildRig) =>
  await lookAfterTheLoops({
    delivery: { deliverAll: async () => undefined },
    family: { look: async () => undefined },
    rounds: r.rounds,
    nowMs: () => r.fakes.now,
    warn: () => undefined,
    ferrets: {
      standing: async (id: string) => (r.fakes.seated.find(s => s.ferret === id)?.state === 'live' ? 'live' : 'ended'),
      leadStanding: async () => 'gone',
    } as never,
  });

describe('the cap of living loop ferrets', () => {
  it.each([
    ['the project allows two', { machine: 8, project: 2 }, 'project unfiled is at its limit of live loop ferrets'],
    ['the machine allows two', { machine: 2, project: 4 }, 'the machine is at its limit of live loop ferrets'],
  ])('should hold six reviewers to two at a time when %s, and the run passes', async (_what, ceiling, words) => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'large', risk: 'high' });
      fakes.ceiling = ceiling;
    });
    let most = 0;

    for (let look = 0; look < 40 && (await r.run())?.state === 'active'; look += 1) {
      await r.tick();
      most = Math.max(most, r.fakes.live().length);
      await act(r, {});
      r.fakes.advance(15_000);
    }

    expect(most).toBe(2);
    expect((await r.run())?.state).toBe('passed');
    expect((await r.told()).some(text => text.includes(words))).toBe(true);
    expect((await r.rounds.round('F12', 1))?.missed).not.toBe(true);
  });

  it('should leave the seats of a closed round that ended by themselves to the sweep, so their helpers are still stopped', async () => {
    const r = await rebuildRig();
    const asked: string[] = [];
    const stopAll = r.fakes.loopFerrets.stopAll;
    r.fakes.loopFerrets.stopAll = async (ferret, why) => {
      asked.push(ferret);
      return await stopAll(ferret, why);
    };
    await r.tick();
    await act(r, {});
    await r.tick();
    const first = r.fakes.live('review:')[0];
    if (first === undefined) throw new Error('nobody reviews');
    for (let look = 0; look < 6 && (await r.round())?.n === 1; look += 1) {
      for (const each of r.fakes.live('review:')) each.state = 'ended';
      await r.tick();
      r.fakes.advance(15_000);
    }
    expect((await r.round())?.n).toBe(2);
    await r.tick();
    await r.tick();

    expect(asked).toContain(first.ferret);
  });

  it.each([0, 1])(
    'should leave every seat of a finished run to the look after the loops, with %i red builds: nobody stays on the list',
    async reds => {
      const r = await rebuildRig();
      let left = reds;
      const redOnes = new Set<string>();
      const seen = new Set<string>();
      r.fakes.red = (commit: string) => {
        if (!seen.has(commit)) {
          seen.add(commit);
          if (left > 0) {
            left -= 1;
            redOnes.add(commit);
          }
        }
        return redOnes.has(commit);
      };
      for (let look = 0; look < 40 && (await r.run())?.state === 'active'; look += 1) {
        await r.tick();
        await act(r, {});
        r.fakes.advance(15_000);
      }
      for (let look = 0; look < 5; look += 1) await after(r);

      expect((await r.run())?.state).toBe('passed');
      expect(await r.rounds.rolesOfEndedRuns()).toEqual([]);
    },
  );

  it('should wake the builder the owner brought back during its red checks, with a cap of one: it is not counted against itself', async () => {
    const r = await rebuildRig(fakes => {
      fakes.ceiling = { machine: 8, project: 1 };
    });
    r.fakes.red = () => true;
    await r.tick();
    const builder = r.fakes.live('builder')[0];
    if (builder === undefined) throw new Error('nobody builds');
    await act(r, {});
    const red = r.fakes.red;
    r.fakes.red = (commit: string) => {
      builder.state = 'live';
      return red(commit);
    };
    await r.tick();
    r.fakes.red = red;

    for (let look = 0; look < 40; look += 1) {
      r.fakes.advance(MINUTE);
      await r.tick();
    }

    expect(builder.told.length).toBeGreaterThan(1);
    expect((await r.told()).some(text => text.includes('at its limit'))).toBe(false);
  });

  it('should refuse only the start whose count failed: the others get their turn, and it is tried again at the next look', async () => {
    const r = await rebuildRig(fakes => {
      fakes.task = facts({ size: 'large', risk: 'high' });
    });
    await r.tick();
    await act(r, {});
    const { ceiling } = r.fakes;
    let asked = 0;
    Object.defineProperty(r.fakes, 'ceiling', {
      get: () => {
        asked += 1;
        if (asked === 1) throw new Error('the settings cannot be read');
        return ceiling;
      },
    });

    await r.tick();
    await new Promise(resolve => setTimeout(resolve, 50));
    const slots = r.fakes.live('review:').map(each => each.slot);
    r.fakes.advance(15_000);
    await r.tick();

    expect(slots).toHaveLength(5);
    expect(slots).not.toContain('review:1:1');
    expect(r.fakes.live('review:')).toHaveLength(6);
  });

  describe('a start that never answers', () => {
    /** The first reviewer's start hangs for ever; the tick that asked for it is left running. */
    const hanging = async (ceiling?: { machine: number; project: number }) => {
      const r = await rebuildRig(fakes => {
        fakes.task = facts({ size: 'large', risk: 'high' });
        if (ceiling !== undefined) fakes.ceiling = ceiling;
      });
      await r.tick();
      await act(r, {});
      const start = r.fakes.loopFerrets.start;
      r.fakes.loopFerrets.start = async request =>
        request.requestId.includes(':review:1:1:') ? await new Promise<never>(() => undefined) : await start(request);
      void r.tick();
      await new Promise(resolve => setTimeout(resolve, 50));
      return r;
    };

    it('should not hold the other starts: they go on beside it', async () => {
      const r = await hanging();

      expect(r.fakes.live('review:').map(each => each.slot)).toEqual([
        'review:2:1',
        'review:1:2',
        'review:2:2',
        'review:1:3',
        'review:2:3',
      ]);
    });

    it('should cost one place of the cap while it hangs', async () => {
      const r = await hanging({ machine: 64, project: 3 });

      expect(r.fakes.live('review:')).toHaveLength(2);
    });
  });
});
