/** The list on the notice "N ferrets are due to be deleted": which ones, Keep beside each and for all, and what a refusal says. */
import { afterEach, describe, expect, it, spyOn } from 'bun:test';
import type { ComponentType } from 'react';
import {
  createDueFerretsView,
  createOldFerretsSettings,
  deleteWords,
  goesOn,
  whenWords,
} from '../../../app/views/due-ferrets.tsx';
import type { DeletingChoice, DueFerret, DueFerretsView, KeepFerrets } from '../../../contract/index.ts';
import { type Call, scripted } from './support/client.ts';
import { interact, type Mounted, mount, must } from './support/dom.ts';

let mounted: Mounted | undefined;
let later: { mockRestore: () => void } | undefined;
afterEach(async () => {
  await mounted?.unmount();
  mounted = undefined;
  later?.mockRestore();
  later = undefined;
});

const settle = async (): Promise<void> => {
  await interact(async () => {
    for (let turn = 0; turn < 8; turn += 1) await new Promise(resolve => setTimeout(resolve, 0));
  });
};

const CONTEXT = [
  'Your setting deletes a stopped ferret after 30 days.',
  '',
  '- An old line of the notice',
  '',
  'A deleted ferret cannot be brought back.',
].join('\n');

interface Options {
  readonly raiseKey?: string;
  readonly refuse?: boolean;
  readonly unread?: boolean;
  /** Deleted between the reading and the press. */
  readonly gone?: number;
  readonly total?: number;
  readonly settings?: boolean;
  /** The item that asks now, where it is not the one that is open. */
  readonly asks?: string;
  /** Deleting has begun. */
  readonly begun?: boolean;
}

/** When one that is let go now stops being held. */
const TOMORROW = new Date(Date.now() + 23.9 * 3_600_000).toISOString();

/** The page's own clock moves on past the second tap of one finger. */
const aMoment = (): void => {
  const now = performance.now.bind(performance);
  later = spyOn(performance, 'now').mockImplementation(() => now() + 850);
};

const draw = async (count: number, options: Options = {}) => {
  const kept = new Set<string>();
  const letGo = new Set<string>();
  let setting: Pick<DueFerretsView, 'deleteAfterMs' | 'begins' | 'ask'> = {
    deleteAfterMs: 30 * 86_400_000,
    begins: 'asks',
    ask: options.asks ?? 'A7',
  };
  if (options.begun === true) setting = { deleteAfterMs: 30 * 86_400_000 };
  const calls: Call[] = [];
  const all = Array.from({ length: count }, (_, at) => `mxko2u9z-${(0x1000_0000 + at).toString(16)}`);
  const list = (after = false) => ({
    ferrets: all
      .filter((_, at) => !after || at !== options.gone)
      .map((id, at) => ({
        id,
        ...(at === 1 ? {} : { name: `willow${String(at)}`, title: 'Sort the seed list', folder: 'work/garden' }),
        endedAt: '2026-11-03T18:00:00.000Z',
        kept: kept.has(id),
        ...(letGo.has(id) ? { staysUntil: TOMORROW } : {}),
      })),
    total: options.total ?? count,
    kept: all.filter((id, at) => kept.has(id) && (!after || at !== options.gone)).length,
    ...(options.settings === true ? { deleteAfterMs: null } : setting),
  });
  const press = (keep: boolean) => (call: Call) => {
    if (options.refuse === true) return new Error('This device may not do that.');
    const { ferrets } = call.body as KeepFerrets;
    for (const id of ferrets === 'all' ? all : ferrets) {
      if (keep) letGo.delete(id);
      else if (kept.has(id)) letGo.add(id);
      keep ? kept.add(id) : kept.delete(id);
    }
    return list(true);
  };
  const client = scripted(
    {
      'GET /v1/archived-ferrets': () => (options.unread === true ? new Error('gone') : list()),
      'POST /v1/archived-ferrets/keep': press(true),
      'POST /v1/archived-ferrets/let-go': press(false),
      'POST /v1/archived-ferrets/deleting': (call: Call) => {
        setting =
          (call.body as DeletingChoice).choice === 'never'
            ? { deleteAfterMs: null }
            : { deleteAfterMs: 30 * 86_400_000, begins: '2027-01-04T18:00:00.000Z' as never };
        return list();
      },
    },
    calls,
  );
  const Notice = createDueFerretsView(client);
  const Settings = createOldFerretsSettings(client) as ComponentType;
  mounted = await mount(
    options.settings === true ? (
      <Settings />
    ) : (
      <Notice value={{ ask: 'A7', raiseKey: options.raiseKey ?? 'ferrets.delete-warning:1', context: CONTEXT }} />
    ),
  );
  await settle();
  const root = mounted.container;
  const button = (label: string): HTMLButtonElement =>
    must(
      [...root.querySelectorAll('button')].find(
        each => (each.getAttribute('aria-label') ?? each.textContent) === label,
      ),
      label,
    );
  return {
    root,
    calls,
    rows: () => root.querySelectorAll('[data-due-ferret]').length,
    kept: () => root.querySelectorAll('[data-kept]').length,
    said: () => root.textContent ?? '',
    button,
    press: async (label: string) => {
      await interact(() => button(label).click());
      await settle();
    },
  };
};

describe('the ferrets that are due to be deleted, on their notice', () => {
  it('says which ones: name, title, folder and the day they stopped; the notice’s own old lines are not drawn twice', async () => {
    const { rows, said } = await draw(3);
    expect(rows()).toBe(3);
    expect(said()).toContain('Willow0 Sort the seed list');
    expect(said()).toContain('work/garden · stopped Nov 3, 2026');
    expect(said()).toContain('A ferret');
    expect(said()).toContain('A deleted ferret cannot be brought back.');
    expect(said()).not.toContain('An old line');
  });

  it('Keep keeps one, a second press lets go of it', async () => {
    const { press, kept, button, calls, said } = await draw(3);
    await press('Keep Willow0');
    expect(kept()).toBe(1);
    expect(said()).toContain('1 of 3 kept');
    expect(button('Willow0 is kept. Press to let it go.').getAttribute('aria-pressed')).toBe('true');
    // The second tap of the same finger does not let go of it.
    await press('Willow0 is kept. Press to let it go.');
    expect(kept()).toBe(1);
    aMoment();
    await press('Willow0 is kept. Press to let it go.');
    expect(kept()).toBe(0);
    const body = { ferrets: ['mxko2u9z-10000000'], scope: 'due' };
    expect(calls.filter(call => call.body !== undefined).map(call => [call.route, call.body])).toEqual([
      ['POST /v1/archived-ferrets/keep', body],
      ['POST /v1/archived-ferrets/let-go', body],
    ]);
  });

  it('Keep all keeps every one, also those not drawn; Keep none stands at another place, below the list', async () => {
    const { press, kept, rows, said, button, root } = await draw(25);
    expect(rows()).toBe(10);
    await press('Keep all 25');
    expect(said()).toContain('25 of 25 kept');
    await press('Show all 25');
    expect([rows(), kept()]).toEqual([25, 25]);
    // The second tap of the same finger finds the same button, and it does nothing.
    expect(button('Keep all 25').disabled).toBe(true);
    const last = must(root.querySelector('li:last-child'), 'the last line');
    expect(last.compareDocumentPosition(button('Keep none')) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
    await press('Keep none');
    expect(kept()).toBe(0);
    expect(button('Keep all 25').disabled).toBe(false);
    // It stays where it is, off: what stands under it does not move up under the finger.
    expect(button('Keep none').disabled).toBe(true);
  });

  it('once deleting has begun, one that is let go says when it goes, and Keep takes it back; before that it says nothing', async () => {
    const { press, root } = await draw(2, { begun: true });
    const goes = () => root.querySelector('[data-goes]')?.textContent;
    await press('Keep Willow0');
    aMoment();
    expect(goes()).toBeUndefined();
    await press('Willow0 is kept. Press to let it go.');
    expect(goes()).toMatch(/^Let go: goes (today|tomorrow), [A-Z][a-z]{2} \d{1,2}\. Press Keep to save it\.$/u);
    await press('Keep Willow0');
    expect(goes()).toBeUndefined();
  });

  it('one that is not past its age when its day is over says no day, nor while the setting waits or is off', () => {
    const ferret = {
      id: 'mxko2u9z-10000000',
      endedAt: '2026-12-01T18:00:00.000Z',
      kept: false,
      staysUntil: '2026-12-30T18:00:00.000Z',
    } as unknown as DueFerret;
    const said = (setting: object) => goesOn(ferret, { ferrets: [], total: 1, kept: 0, ...setting } as DueFerretsView);
    expect(said({ deleteAfterMs: 29 * 86_400_000 })).toBe(ferret.staysUntil as string);
    expect(said({ deleteAfterMs: 30 * 86_400_000 })).toBeUndefined();
    expect(said({ deleteAfterMs: 7 * 86_400_000, begins: 'asks' })).toBeUndefined();
    expect(said({ deleteAfterMs: null })).toBeUndefined();
  });

  it('a refused press says why and changes nothing', async () => {
    const { press, kept, root } = await draw(2, { refuse: true });
    await press('Keep Willow0');
    expect(kept()).toBe(0);
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('This device may not do that.');
  });

  it('a list that cannot be read says so and what it means; an empty one says that nothing is due', async () => {
    const { root } = await draw(2, { unread: true });
    expect(root.querySelector('[role="alert"]')?.textContent).toBe('The list cannot be read now.');
    await mounted?.unmount();
    expect((await draw(0)).said()).toContain('Nothing is due to be deleted now.');
  });

  it('one that is gone when Keep arrives is never said to be kept', async () => {
    const { press, said, root } = await draw(2, { gone: 0 });
    await press('Keep Willow0');
    expect(root.querySelector('[role="alert"]')?.textContent).toBe(
      'Willow0 is not in this list any more, so it was not kept.',
    );
    expect(said()).toContain('None is kept');
  });

  it('more than one answer lists: the button names them all, and the list says that it is not whole', async () => {
    const { said, button } = await draw(12, { total: 1_312 });
    expect(button('Keep all 1312')).toBeDefined();
    expect(said()).toContain('These are the first 12 of 1312, the ones that stopped first.');
  });

  it('Settings lists every archived one with the same presses, and says when they are deleted', async () => {
    const { calls, press, said } = await draw(2, { settings: true });
    expect(said()).toContain('No ferret is deleted by age: deleteAfter is off');
    await press('Keep Willow0');
    expect(calls.at(-1)?.body).toEqual({ ferrets: ['mxko2u9z-10000000'], scope: 'archived' });
    await mounted?.unmount();
    expect((await draw(0, { settings: true })).said()).toContain('No ferret is archived.');
  });

  it.each([
    [{}, 'The computer has just started.'],
    [{ deleteAfterMs: 86_400_000 }, 'Each one is deleted 1 day after it stopped, unless you keep it.'],
    [{ deleteAfterMs: 36 * 3_600_000 }, 'deleted 36 hours after'],
    [
      { deleteAfterMs: 30 * 86_400_000, begins: 'asks' },
      'First you are asked on the agenda, and nothing goes until 7 days after your yes.',
    ],
    [{ deleteAfterMs: 30 * 86_400_000, begins: '2027-01-04T18:00:00.000Z' }, 'Nothing goes before Jan 4, 2027.'],
  ])('when: %p', (setting, words) => {
    expect(whenWords({ ferrets: [], total: 0, kept: 0, ...setting } as DueFerretsView)).toContain(words);
  });

  it('the big button says how many go and when; after it the page says the day', async () => {
    const { press, calls, said, root } = await draw(3);
    expect(root.querySelector('[data-deleting="begin"]')?.textContent).toBe('Delete them in 7 days');
    await press('Keep Willow0');
    await press('Delete 2 in 7 days');
    expect(calls.at(-1)).toMatchObject({
      route: 'POST /v1/archived-ferrets/deleting',
      body: { choice: 'begin', ask: 'A7' },
    });
    expect(root.querySelectorAll('button[data-deleting]')).toHaveLength(0);
    expect(said()).toContain('The first ones go on Jan 4, 2027.');
  });

  it('the day stands over the list and is brought in sight once, after the press alone', async () => {
    const brought: Element[] = [];
    const real = HTMLElement.prototype.scrollIntoView;
    HTMLElement.prototype.scrollIntoView = function () {
      brought.push(this);
    };
    try {
      const { root } = await draw(12);
      expect(brought).toHaveLength(0);
      await click(root.querySelector('[data-deleting="begin"]'));
      await settle();
      const day = root.querySelector('[data-deleting="answered"]');
      const list = root.querySelector('[data-due-ferret]');
      if (day === null || list === null) throw new Error('the day and the list');
      expect(day.compareDocumentPosition(list) & Node.DOCUMENT_POSITION_FOLLOWING).not.toBe(0);
      expect(brought).toEqual([day]);
      await click(root.querySelector('button[aria-label^="Keep "]'));
      await settle();
      expect(brought).toHaveLength(1);
    } finally {
      HTMLElement.prototype.scrollIntoView = real;
    }
  });

  it('Never delete any switches it off and says so', async () => {
    const { press, calls, said, root } = await draw(3);
    await press('Never delete any');
    expect(calls.at(-1)?.body).toEqual({ choice: 'never' });
    expect(root.querySelectorAll('button[data-deleting]')).toHaveLength(0);
    expect(said()).toContain('No ferret is deleted by age now.');
  });

  it('the two buttons stand on the item that asks alone: not on an older one, not in Settings', async () => {
    expect((await draw(2, { asks: 'A9' })).root.querySelectorAll('button[data-deleting]')).toHaveLength(0);
    await mounted?.unmount();
    expect((await draw(2, { settings: true })).root.querySelectorAll('button[data-deleting]')).toHaveLength(0);
  });

  it.each([
    [1, 0, 'Delete it in 7 days'],
    [12, 0, 'Delete them in 7 days'],
    [12, 2, 'Delete 10 in 7 days'],
    [12, 12, 'Keep these, delete later ones'],
  ])('%d due, %d kept: %s', (total, kept, words) => {
    expect(deleteWords({ total, kept })).toBe(words);
  });

  it('draws nothing for another notice of Ferrets', async () => {
    const { root, calls } = await draw(2, { raiseKey: 'ferrets.other:1' });
    expect(root.textContent).toBe('');
    expect(calls).toEqual([]);
  });
});
