import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { type PlanOnPage, usePlanAsk } from '../../../app/hooks/use-plan-ask.ts';
import { spin, tableOf } from '../../support/app/agenda-mount.tsx';

ensureDom();
let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const draw = async (ask: Parameters<typeof usePlanAsk>[2], hasCopy = true) => {
  const { runtime } = tableOf();
  let last: PlanOnPage | undefined;
  const Probe = () => {
    last = usePlanAsk(runtime, 'A9', ask, hasCopy, true, { panel: 5, look: [0, 5] });
    return null;
  };
  mounted = await mount(<Probe />);
  return () => last;
};
const wait = async (): Promise<void> => {
  await interact(async () => await new Promise(resolve => setTimeout(resolve, 30)));
  await spin(20);
};

describe('the waits of a plan’s item', () => {
  it('a view that never says what it shows gives way to the item’s own copy, and the yes is free', async () => {
    const now = await draw({ raiser: 'board', raiseKey: 'board.spec:F12:v4' });
    expect(now()?.canApprove).toBe(false);
    await wait();
    expect(now()?.shown).toEqual({ by: 'copy' });
    // Only once that copy stands on the page whole.
    expect(now()?.canApprove).toBe(false);
    await interact(() => now()?.onCopy(true));
    expect(now()?.canApprove).toBe(true);
    await interact(() => now()?.onCopy(false));
    expect(now()?.canApprove).toBe(false);
  });

  it('a slow view of a design stays: its item has no copy to give way to', async () => {
    const now = await draw({ raiser: 'board', raiseKey: 'board.design:F12:v4' }, false);
    await wait();
    expect(now()?.shown.by).toBe('panel');
    expect(now()?.unseen).toBe(false);
    expect(now()?.canApprove).toBe(false);
    await interact(() => now()?.onSeen({ task: 'F12', version: 4, newest: 4, canApprove: true, whole: true }));
    expect(now()?.canApprove).toBe(true);
  });

  it('a newer item that is found nowhere is looked for again, then said to be missing', async () => {
    const now = await draw({ raiser: 'board', raiseKey: 'board.spec:F12:v4', closeReason: 'superseded' });
    await wait();
    expect(now()?.newer).toEqual({ looked: true });
  });

  it('an ordinary item has nothing of this', async () => {
    const now = await draw({ raiser: 'ferret-1', raiseKey: undefined });
    expect(now()).toBeUndefined();
  });
});
