import { describe, expect, it } from 'bun:test';
import { interact, mount, must, settleUntil } from '@ferretry/app/testing';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { tidySettings } from '../../app/surfaces.tsx';
import {
  confirmRows,
  confirmTitle,
  itemsWords,
  keptOnPurpose,
  LARGEST_SHOWN,
  leftAfter,
  planKey,
} from '../../app/tidy-model.ts';
import type { ScratchPlanView } from '../../contract/index.ts';

const e = (name: string, bytes: number, kind: 'file' | 'directory' | 'symlink' = 'file') => ({ name, bytes, kind });
const ferret = (id: string, name: string, entries: ReturnType<typeof e>[], eligible = true): ScratchPlanView =>
  eligible
    ? ({
        ferret: id as never,
        name,
        directory: `/wt/${id}`,
        bytes: entries.reduce((s, x) => s + x.bytes, 0),
        entries,
        eligible: true,
      } as ScratchPlanView)
    : ({
        ferret: id as never,
        name,
        directory: `/wt/${id}`,
        bytes: 1,
        entries,
        eligible: false,
        reason: 'not stopped',
      } as ScratchPlanView);

const SEVEN = [
  e('a.log', 700),
  e('b.log', 600),
  e('c.log', 500),
  e('d.log', 400),
  e('e.log', 300),
  e('f.log', 200),
  e('g.log', 100),
];

describe('the rows of the ask', () => {
  it('lists the LARGEST names biggest first, says "and N more", and counts files', () => {
    const [row] = confirmRows([ferret('f1', 'Kit', [...SEVEN].reverse())]);
    expect(row?.files).toBe(7);
    expect(row?.largest.map(x => x.name)).toEqual(['a.log', 'b.log', 'c.log', 'd.log', 'e.log']);
    expect(row?.largest).toHaveLength(LARGEST_SHOWN);
    expect(row?.more).toBe(2);
    expect(row?.bytes).toBe(2800);
  });
  it('names what stays and why: a link and .git are never deleted, so they are not counted as going', () => {
    const [row] = confirmRows([ferret('f1', 'Kit', [e('report.md', 20_000), e('shared', 0, 'symlink'), e('.git', 5)])]);
    expect(row?.files).toBe(1);
    expect(row?.kept.map(x => x.name)).toEqual(['shared', '.git']);
    expect(row?.kept[0]?.why).toContain('link');
    expect(keptOnPurpose(e('x', 1, 'symlink'))).toBe(true);
  });
  it('shows only the eligible ferrets, with the title that counts them', () => {
    const rows = confirmRows([
      ferret('f1', 'Kit', SEVEN),
      ferret('f2', 'Ada', SEVEN, false),
      ferret('f3', 'Bo', SEVEN),
    ]);
    expect(rows.map(x => x.name)).toEqual(['Kit', 'Bo']);
    expect(confirmTitle(rows)).toBe('Delete the files of 2 stopped ferrets?');
    expect(confirmTitle(rows.slice(0, 1))).toBe('Delete the files of 1 stopped ferret?');
  });
  it('tells a changed list from the same one (a name, a size, a ferret), whatever the order', () => {
    const a = [ferret('f1', 'Kit', SEVEN), ferret('f3', 'Bo', [e('x', 1)])];
    expect(planKey([...a].reverse())).toBe(planKey(a));
    expect(planKey([ferret('f1', 'Kit', SEVEN)])).not.toBe(planKey(a));
    expect(planKey([ferret('f1', 'Kit', [...SEVEN.slice(1), e('g.log', 101)]), a[1] as ScratchPlanView])).not.toBe(
      planKey(a),
    );
    // A ferret that is merely kept (not eligible) is not part of what is deleted.
    expect(planKey([...a, ferret('f9', 'Zed', SEVEN, false)])).toBe(planKey(a));
  });
  it('says what is still there after a sweep, by name, with the reason', () => {
    const shown = confirmRows([
      ferret('f1', 'Kit', [e('report.md', 20_000), e('shared', 0, 'symlink')]),
      ferret('f2', 'Ada', [e('gone.txt', 5)]),
    ]);
    const after = [ferret('f1', 'Kit', [e('report.md', 20_000), e('shared', 0, 'symlink')])];
    const left = leftAfter(shown, after);
    expect(left.map(x => [x.name, x.ferret])).toEqual([
      ['report.md', 'Kit'],
      ['shared', 'Kit'],
    ]);
    expect(left[0]?.why).toBe('could not be removed');
    expect(left[1]?.why).toContain('link, kept on purpose');
  });
});

/** The page over a fake daemon: `GET /v1/gc` answers the CURRENT plan, `POST /v1/gc` empties the eligible ones. */
const world = (first: ScratchPlanView[]) => {
  const state = {
    plan: first,
    sweeps: 0,
    reads: 0,
    changeOnRead: undefined as undefined | (() => void),
    /** Holds the SECOND read of the list (the one at Delete) until released. */
    holdRead: undefined as undefined | Promise<void>,
    /** Holds the sweep once it is sent until released. */
    holdSweep: undefined as undefined | Promise<void>,
    /** The sweep goes through on the daemon, but its answer is lost. */
    loseAnswer: false,
  };
  const client = {
    call: async (key: string) => {
      if (key === 'GET /v1/gc') {
        state.reads += 1;
        if (state.reads === 2) state.changeOnRead?.();
        const answer = state.plan;
        if (state.reads === 2) await state.holdRead;
        return answer;
      }
      if (key === 'POST /v1/gc') {
        state.sweeps += 1;
        await state.holdSweep;
        // As the daemon does: every direct child goes except a link and .git, which count as failures and stay.
        const going = state.plan.filter(p => p.eligible);
        let bytes = 0;
        let failures = 0;
        state.plan = state.plan.flatMap(p => {
          if (!p.eligible) return [p];
          const stays = p.entries.filter(keptOnPurpose);
          failures += stays.length;
          bytes += p.entries.filter(x => !keptOnPurpose(x)).reduce((s, x) => s + x.bytes, 0);
          return stays.length === 0 ? [] : [ferret(p.ferret, p.name ?? p.ferret, stays)];
        });
        if (state.loseAnswer) throw new Error('the connection dropped');
        return { ferrets: going.length, bytes, failures };
      }
      throw new Error(`unexpected ${key}`);
    },
    subscribe: () => () => {},
  } as unknown as PluginClient;
  return { state, Page: tidySettings(client) };
};
const body = (): string => document.body.textContent ?? '';
const press = async (selector: string): Promise<void> => {
  await interact(() => (must(document.querySelector(selector), selector) as HTMLElement).click());
};
const clearNow = async (): Promise<void> => {
  await interact(() => {
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Clear now');
    (must(button, 'Clear now') as HTMLElement).click();
  });
};

describe('"Clear now" asks first', () => {
  it('opens the ask with names, sizes and "This cannot be undone", deletes nothing, and Keep is first and holds the focus', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN), ferret('f2', 'Ada', [e('report.md', 20_000)])]);
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    expect(body()).toContain('Delete the files of 2 stopped ferrets?');
    expect(body()).toContain('This cannot be undone.');
    expect(body()).toContain('report.md');
    expect(body()).toContain('and 2 more');
    expect(w.state.sweeps).toBe(0);
    const buttons = [...document.querySelectorAll('[data-tidy-keep], [data-tidy-delete]')].map(b => b.textContent);
    expect(buttons).toEqual(['Keep', 'Delete']);
    expect(document.activeElement?.hasAttribute('data-tidy-keep')).toBe(true);
    await m.unmount();
  });

  it('Keep closes the ask and deletes nothing', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-keep]');
    await settleUntil(() => document.querySelector('[data-tidy-ask]') === null, 'the ask closed', interact);
    expect(w.state.sweeps).toBe(0);
    await m.unmount();
  });

  it('Delete sweeps once the list is the one that was shown, and says what went', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => document.querySelector('[data-tidy-last]') !== null, 'the report', interact);
    expect(w.state.sweeps).toBe(1);
    expect(body()).toContain('Cleared 3 kB from 1 ferret(s).');
    await m.unmount();
  });

  it('when the list changed since it was shown: nothing is deleted and the person is told to look again', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    w.state.changeOnRead = () => {
      w.state.plan = [ferret('f1', 'Kit', SEVEN), ferret('f2', 'Ada', [e('new.txt', 9)])];
    };
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => document.querySelector('[data-tidy-notice]') !== null, 'the notice', interact);
    expect(body()).toContain('The list changed, look again. Nothing was deleted.');
    expect(w.state.sweeps).toBe(0);
    expect(document.querySelector('[data-tidy-ask]')).toBeNull();
    // The page now shows the new list.
    expect(body()).toContain('Ada');
    await m.unmount();
  });

  it('after a sweep that left an item, names WHICH and why (a link kept on purpose)', async () => {
    const w = world([ferret('f1', 'Kit', [e('report.md', 20_000), e('shared', 0, 'symlink')])]);
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    expect(body()).toContain('Stays:');
    expect(body()).toContain('a link, kept on purpose');
    await press('[data-tidy-delete]');
    await settleUntil(() => document.querySelector('[data-tidy-left]') !== null, 'the list of what is left', interact);
    const left = must(document.querySelector('[data-tidy-left]'), 'left').textContent ?? '';
    expect(left).toContain('shared');
    expect(left).toContain('(Kit)');
    expect(left).toContain('a link, kept on purpose');
    expect(left).not.toContain('report.md');
    expect(body()).toContain('1 item(s) are still there:');
    await m.unmount();
  });

  it('Keep or Escape while the list is being read AGAIN cancels: nothing is swept', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    let release: () => void = () => {};
    w.state.holdRead = new Promise<void>(resolve => {
      release = resolve;
    });
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => w.state.reads === 2, 'the second read', interact);
    await press('[data-tidy-keep]');
    await settleUntil(() => document.querySelector('[data-tidy-ask]') === null, 'the ask closed', interact);
    release();
    await interact(async () => {
      await new Promise(resolve => setTimeout(resolve, 50));
    });
    expect(w.state.sweeps).toBe(0);
    await m.unmount();
  });

  it('once the sweep is sent, Keep and Escape do nothing: the dialog stays and says it is deleting', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    let release: () => void = () => {};
    w.state.holdSweep = new Promise<void>(resolve => {
      release = resolve;
    });
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => w.state.sweeps === 1, 'the sweep sent', interact);
    await press('[data-tidy-keep]');
    await interact(() => {
      (document.activeElement ?? document.body).dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      );
    });
    expect(document.querySelector('[data-tidy-ask]')).not.toBeNull();
    expect(body()).toContain('Deleting…');
    release();
    await settleUntil(() => document.querySelector('[data-tidy-last]') !== null, 'the report', interact);
    expect(document.querySelector('[data-tidy-ask]')).toBeNull();
    expect(w.state.sweeps).toBe(1);
    await m.unmount();
  });

  it('after a sweep whose answer was lost, the plan is read again and shown as it is now', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    w.state.loseAnswer = true;
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => body().includes('the connection dropped'), 'the error', interact);
    // The sweep did go through on the daemon: the list now shown is the one read afterwards, not the one from before.
    await settleUntil(() => body().includes('Nothing to clear right now.'), 'the list read again', interact);
    expect(w.state.reads).toBe(3);
    await m.unmount();
  });
});

describe('what the ask counts', () => {
  it('counts a folder as an item, not as a file', () => {
    const [row] = confirmRows([ferret('f1', 'Kit', [e('node_modules', 5_000_000, 'directory')])]);
    expect(row?.files).toBe(1);
    expect(itemsWords(1)).toBe('1 item');
    expect(itemsWords(2)).toBe('2 items');
  });
  it('leaves out a ferret with nothing to delete (only a link or .git), here and on the page', async () => {
    const plan = [
      ferret('f1', 'Kit', [e('shared', 0, 'symlink'), e('.git', 3)]),
      ferret('f2', 'Ada', [e('report.md', 1_000)]),
    ];
    expect(confirmRows(plan).map(x => x.name)).toEqual(['Ada']);
    const w = world([ferret('f1', 'Kit', [e('shared', 0, 'symlink')])]);
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    expect(body()).toContain('Nothing to clear right now.');
    const button = [...document.querySelectorAll('button')].find(b => b.textContent === 'Clear now');
    expect((button as HTMLButtonElement).disabled).toBe(true);
    await m.unmount();
  });
});

describe('the page button while nothing is being cleared', () => {
  it('goes back to "Clear now" at once when Keep cancels a delete that is still reading the list', async () => {
    const w = world([ferret('f1', 'Kit', SEVEN)]);
    let release: () => void = () => {};
    w.state.holdRead = new Promise<void>(resolve => {
      release = resolve;
    });
    const m = await mount(<w.Page />);
    await settleUntil(() => body().includes('Can be cleared'), 'the page', interact);
    await clearNow();
    await settleUntil(() => document.querySelector('[data-tidy-ask]') !== null, 'the ask', interact);
    await press('[data-tidy-delete]');
    await settleUntil(() => w.state.reads === 2, 'the second read', interact);
    await press('[data-tidy-keep]');
    await settleUntil(() => document.querySelector('[data-tidy-ask]') === null, 'the ask closed', interact);
    expect(body()).not.toContain('Clearing…');
    release();
    await m.unmount();
  });
});
