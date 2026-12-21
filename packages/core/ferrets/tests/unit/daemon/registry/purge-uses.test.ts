import { describe, expect, test } from 'bun:test';
import { fixedClock } from '@ferretry/kernel/testing';
import { milliseconds } from '@ferretry/std';
import type { FerretId } from '../../../../contract/index.ts';
import { PURGE_USES_UNREADABLE, purgeUses } from '../../../../daemon/lib/registry/purge-uses.ts';

const ferret = 'aa-1' as FerretId;
type Source = { inUse(ferret: FerretId): Promise<string | undefined> };

const rig = (sources: () => readonly Source[]) => {
  const time = fixedClock();
  let armed = 0;
  let cancelled = 0;
  const uses = purgeUses({
    sources,
    answerWaitMs: 100,
    after: (ms, fire) => {
      armed += 1;
      const cancel = time.after(milliseconds(ms), fire);
      return () => {
        cancelled += 1;
        cancel();
      };
    },
  });
  return { uses, time, timers: () => ({ armed, cancelled }) };
};

describe('the current owners of unfinished work at purge admission', () => {
  test('no contribution needs no timer, and ready owners leave no timer behind', async () => {
    let sources: readonly Source[] = [];
    const { uses, timers } = rig(() => sources);
    expect(await uses(ferret)).toBeUndefined();
    expect(timers()).toEqual({ armed: 0, cancelled: 0 });
    sources = [{ inUse: async () => undefined }];
    expect(await uses(ferret)).toBeUndefined();
    expect(timers()).toEqual({ armed: 1, cancelled: 1 });
  });

  test('asks each current owner for this ferret and returns an actual unfinished reason', async () => {
    const asked: string[] = [];
    const { uses } = rig(() => [
      {
        inUse: async id => {
          asked.push(id);
          return undefined;
        },
      },
      {
        inUse: async id => {
          asked.push(id);
          return 'a message is prepared';
        },
      },
    ]);
    expect(await uses(ferret)).toBe('a message is prepared');
    expect(asked).toEqual([ferret, ferret]);
  });

  test('a source list that throws refuses this pass', async () => {
    const { uses, timers } = rig(() => {
      throw new Error('invented source failure');
    });
    expect(await uses(ferret)).toBe(PURGE_USES_UNREADABLE);
    expect(timers()).toEqual({ armed: 0, cancelled: 0 });
  });

  for (const answer of [
    async () => {
      throw new Error('invented owner failure');
    },
    async () => '',
    async () => 4,
  ])
    test('a thrown or malformed answer is unreadable and its timer is cancelled', async () => {
      const { uses, timers } = rig(() => [{ inUse: answer as Source['inUse'] }]);
      expect(await uses(ferret)).toBe(PURGE_USES_UNREADABLE);
      expect(timers()).toEqual({ armed: 1, cancelled: 1 });
    });

  test('a late answer refuses only this pass; the next pass asks the owner afresh', async () => {
    let finish!: (answer: string | undefined) => void;
    let slow = true;
    const { uses, time, timers } = rig(() => [
      {
        inUse: async () =>
          slow
            ? await new Promise(resolve => {
                finish = resolve;
              })
            : undefined,
      },
    ]);
    const first = uses(ferret);
    await time.advance(100);
    expect(await first).toBe(PURGE_USES_UNREADABLE);
    slow = false;
    expect(await uses(ferret)).toBeUndefined();
    finish('a late message is prepared');
    await Promise.resolve();
    expect(timers()).toEqual({ armed: 2, cancelled: 2 });
  });
});
