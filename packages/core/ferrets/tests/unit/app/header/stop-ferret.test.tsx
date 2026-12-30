import { afterEach, describe, expect, it } from 'bun:test';
import { forgetPageLines, noteClientDaemon, pageSays, ShellContext } from '@ferretry/app/testing';
import { useStopFerret } from '../../../../app/features/header/stop-ferret.tsx';
import type { FerretsOpenItems } from '../../../../contract/index.ts';
import { interact, type Mounted, mount, must } from '../support/dom.ts';
import { ferretSummary } from './support.ts';

let mounted: Mounted | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  forgetPageLines();
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};
const click = async (selector: string): Promise<void> => {
  await interact(() => must(document.querySelector<HTMLElement>(selector), selector).click());
  await settle();
};

const STOP = 'POST /v1/ferrets/:ferretId/stop';
const LOOK = 'GET /v1/ferrets/:ferretId';

/** What happened, in order: the stop, the count, the closing and the reading again. */
const open = async (
  items: Partial<FerretsOpenItems> | undefined,
  stopAnswer: () => Promise<unknown> = async () => undefined,
  countWaitMs?: number,
  /** What a look at the ferret says; without one there is none. */
  look?: () => unknown,
): Promise<string[]> => {
  const did: string[] = [];
  const client = {
    call: async (route: string) => {
      did.push(route);
      return (await (route === STOP ? stopAnswer() : look?.())) as never;
    },
  };
  noteClientDaemon(client, 'dm1');
  const provided =
    items === undefined
      ? undefined
      : {
          count: async (ferret: string) => {
            did.push(`count ${ferret}`);
            return 3;
          },
          closeAll: async (ferret: string) => {
            did.push(`close ${ferret}`);
            return 3;
          },
          putAside: (ferret: string) => {
            did.push(`aside ${ferret}`);
            return (closed: boolean) => void did.push(closed ? 'closed for good' : 'back');
          },
          ...items,
        };
  const shell = {
    runtime: {
      appHook: (daemon: string, name: string) =>
        daemon === 'dm1' && name === 'ferrets.open-items' ? provided : undefined,
      subscribe: () => () => undefined,
    },
  } as never;
  const Stops = () => {
    const again = async () => did.push('read again');
    const stopping = useStopFerret(client as never, { id: 'w1' as never }, 'Willow', again, countWaitMs, 0);
    return (
      <>
        <button data-press="" onClick={stopping.ask} type="button">
          Stop
        </button>
        {stopping.window}
      </>
    );
  };
  mounted = await mount(
    <ShellContext.Provider value={shell}>
      <Stops />
    </ShellContext.Provider>,
  );
  expect(did).toEqual([]);
  await click('[data-press]');
  return did;
};
const asks = (): HTMLElement | null => document.querySelector('[role="dialog"]');
const labels = (): (string | null)[] => [...(asks()?.querySelectorAll('button') ?? [])].map(each => each.textContent);

describe('the one window that stops a ferret', () => {
  it('says how many items are open, and Stop and close them stops first and closes after', async () => {
    const did = await open({});
    expect(asks()?.textContent).toContain('Willow has 3 open agenda items. Close them as not needed too?');
    expect(labels()).toEqual(['Cancel', 'Stop only', 'Stop and close them']);
    // A stray Enter stops nothing.
    expect(document.activeElement?.hasAttribute('data-stop-cancel')).toBe(true);
    await click('[data-stop-and-close]');
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'close w1', 'closed for good', 'read again']);
    expect(pageSays('answer')).toEqual(['Willow was stopped, and 3 agenda items were closed as not needed.']);
    expect(asks()).toBeNull();
  });

  it('Stop only leaves the items open; Cancel does nothing at all', async () => {
    const did = await open({});
    await click('[data-stop-cancel]');
    expect(asks()).toBeNull();
    expect(did).toEqual(['count w1']);
    await click('[data-press]');
    await click('[data-stop-only]');
    expect(did).toEqual(['count w1', 'count w1', STOP, 'read again']);
    expect(pageSays()).toEqual(['Willow was stopped.']);
  });

  it('one item is one item', async () => {
    await open({ count: async () => 1, closeAll: async () => 1 });
    expect(asks()?.textContent).toContain('Willow has 1 open agenda item. Close it as not needed too?');
    await click('[data-stop-and-close]');
    expect(pageSays('answer')).toEqual(['Willow was stopped, and 1 agenda item was closed as not needed.']);
  });

  it('asks only about the stop with no open item, with no Agenda, and when the number cannot be read', async () => {
    for (const items of [
      { count: async () => 0 },
      undefined,
      { count: () => Promise.reject(new Error('an older computer')) },
    ]) {
      await open(items);
      expect(asks()?.textContent).toContain('The CLI exits; the transcript stays.');
      expect(labels()).toEqual(['Cancel', 'Stop ferret']);
      await mounted?.unmount();
      mounted = undefined;
    }
  });

  it('cannot be pressed until the number is known', async () => {
    let say: (count: number) => void = () => undefined;
    await open({ count: () => new Promise(resolve => (say = resolve)) });
    const only = () => document.querySelector<HTMLButtonElement>('[data-stop-only]');
    expect(only()?.disabled).toBe(true);
    await interact(() => say(2));
    await settle();
    expect(only()?.disabled).toBe(false);
    expect(asks()?.textContent).toContain('2 open agenda items');
  });

  it('a computer that does not say the number in time does not hold the stop', async () => {
    await open({ count: () => new Promise(() => undefined) }, undefined, 1);
    await interact(async () => await new Promise(resolve => setTimeout(resolve, 5)));
    expect(labels()).toEqual(['Cancel', 'Stop ferret']);
    expect(document.querySelector<HTMLButtonElement>('[data-stop-only]')?.disabled).toBe(false);
  });

  it('goes at the press: the items go with it, and the stop runs behind, once', async () => {
    let stopped: () => void = () => undefined;
    const did = await open({}, () => new Promise<void>(resolve => (stopped = resolve)));
    await click('[data-stop-and-close]');
    expect(asks()).toBeNull();
    expect(did).toEqual(['count w1', 'aside w1', STOP]);
    expect(pageSays('answer')).toEqual(['Willow is being stopped.']);
    // A second press while it runs asks nothing and stops nothing twice.
    await click('[data-press]');
    expect(asks()).toBeNull();
    expect(did).toEqual(['count w1', 'aside w1', STOP]);
    expect(pageSays('answer')).toEqual(['Willow is being stopped.']);
    await interact(() => stopped());
    await settle();
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'close w1', 'closed for good', 'read again']);
    expect(pageSays('answer')).toEqual(['Willow was stopped, and 3 agenda items were closed as not needed.']);
    // It is over: the next press asks again.
    await click('[data-press]');
    expect(asks()).not.toBeNull();
  });

  it('runs to its end when the page it was pressed on is gone', async () => {
    let stopped: () => void = () => undefined;
    const did = await open({}, () => new Promise<void>(resolve => (stopped = resolve)));
    await click('[data-stop-and-close]');
    await mounted?.unmount();
    mounted = undefined;
    stopped();
    await settle();
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'close w1', 'closed for good', 'read again']);
    expect(pageSays('answer')).toEqual(['Willow was stopped, and 3 agenda items were closed as not needed.']);
  });

  it('an Agenda that cannot put them aside closes them all the same', async () => {
    const did = await open({ putAside: undefined });
    await click('[data-stop-and-close]');
    expect(did).toEqual(['count w1', STOP, 'close w1', 'read again']);
  });

  const lost = (delivery: string) => () =>
    Promise.reject(Object.assign(new Error('the connection was lost'), { status: 0, carrier: true, delivery }));

  it('a stop whose answer was lost is looked at until it is over, and its items are closed', async () => {
    const states = ['idle', undefined, 'stopped'];
    const did = await open({}, lost('unknown'), undefined, () => {
      const state = states.shift();
      if (state === undefined) throw new Error('still away');
      return ferretSummary('w1', { state } as never);
    });
    await click('[data-stop-and-close]');
    await settle();
    expect(did).toEqual(['count w1', 'aside w1', STOP, LOOK, LOOK, LOOK, 'close w1', 'closed for good', 'read again']);
    expect(pageSays('answer')).toEqual(['Willow was stopped, and 3 agenda items were closed as not needed.']);
  });

  it('one that nobody saw stop may still be running, and its items are there again', async () => {
    const did = await open({}, lost('unknown'), undefined, () => ferretSummary('w1', { state: 'idle' } as never));
    await click('[data-stop-and-close]');
    await settle();
    await settle();
    await settle();
    expect(did.filter(each => each === LOOK)).toHaveLength(10);
    expect(did.slice(-2)).toEqual(['back', 'read again']);
    expect(pageSays('refused')).toEqual(['Willow may still be running: the connection was lost']);
  });

  it('one that never left the phone was not stopped, and is not looked for', async () => {
    const did = await open({}, lost('unsent'));
    await click('[data-stop-and-close]');
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'back', 'read again']);
    expect(pageSays('refused')).toEqual(['Willow was not stopped: the connection was lost']);
  });

  it('a refused stop closes nothing, and the items are there again', async () => {
    const did = await open({}, () => Promise.reject(new Error('the daemon said no')));
    await click('[data-stop-and-close]');
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'back', 'read again']);
    expect(pageSays('refused')).toEqual(['Willow was not stopped: the daemon said no']);
  });

  it('a closing that failed after the stop is said, and the items are there again', async () => {
    const did = await open({ closeAll: () => Promise.reject(new Error('it did not answer')) });
    await click('[data-stop-and-close]');
    expect(did).toEqual(['count w1', 'aside w1', STOP, 'back', 'read again']);
    expect(pageSays('refused')).toEqual(['Willow was stopped, but its agenda items are still open: it did not answer']);
  });

  it('a closing whose answer was lost may be done: that is not known, and it is said so', async () => {
    await open({ closeAll: lost('unknown') });
    await click('[data-stop-and-close]');
    expect(pageSays('refused')).toEqual([
      'Willow was stopped, but its agenda items may still be open: the connection was lost',
    ]);
  });
});
