/** "Allowed for now": on the GitHub page and above a ferret's message box, over a scripted daemon (fake data, no network). */
import { afterEach, describe, expect, it } from 'bun:test';
import { GhPage } from '../../../app/features/github/gh-page.tsx';
import { createLeavesPanel, Leaves } from '../../../app/features/leaves/leaves.tsx';
import { GH_ROWS, type GhLeaveLine } from '../../../contract/index.ts';
import { buttonNamed, click, mount, settle, useManualClock } from '../../support/app-dom.ts';

const mounts: Array<{ unmount: () => Promise<void> }> = [];
afterEach(async () => {
  while (mounts.length > 0) await mounts.pop()?.unmount();
});

const rows = Object.fromEntries(Object.entries(GH_ROWS).map(([row, { start }]) => [row, start]));
const VIEW = { etag: 'e1', rows, damaged: false, problem: false, waiting: [] };
const LATER = () => new Date(Date.now() + 3_600_000).toISOString();
const line = (over: Partial<GhLeaveLine> = {}): GhLeaveLine => ({
  ask: 'A12',
  ferret: 'f-1',
  name: 'willow',
  row: 'label',
  repo: 'acme/app',
  until: LATER(),
  ...over,
});

function world(leaves: GhLeaveLine[]) {
  const calls: { route: string; init?: { params?: Record<string, string>; quiet?: boolean } }[] = [];
  const w = {
    leaves,
    refuse: false,
    calls,
    changed: () => undefined as void,
    client: {
      call: async (route: string, init?: { params?: Record<string, string>; quiet?: boolean }) => {
        calls.push({ route, ...(init === undefined ? {} : { init }) });
        if (route.endsWith('/gh-acts')) return VIEW;
        if (w.refuse) throw new Error('no way');
        if (route.startsWith('DELETE')) w.leaves = w.leaves.filter(each => each.ask !== init?.params?.['ask']);
        return { leaves: w.leaves };
      },
      subscribe: (_event: unknown, heard: () => void) => {
        w.changed = heard;
        return () => undefined;
      },
    },
  };
  return w;
}
const open = async (node: Parameters<typeof mount>[0]) => {
  const mounted = await mount(node);
  mounts.push(mounted);
  await settle();
  return mounted.container;
};
const linesOf = (root: Element) => [...root.querySelectorAll('[data-gh-leave]')].map(each => each.textContent);

describe('allowed for now', () => {
  it('says whose, what, where and until when, and Take back takes that one away', async () => {
    const w = world([line(), line({ ask: 'A13', ferret: 'f-2', name: 'birch', row: 'work' })]);
    const root = await open(<Leaves client={w.client as never} />);
    expect(linesOf(root)).toEqual([
      expect.stringMatching(
        /^willow: Labels, pin and lock in acme\/app, without asking, until \d+:\d\d [AP]M \S+Take back$/u,
      ),
      expect.stringContaining('birch: Pull requests, issues and CI in acme/app'),
    ]);
    // Nobody asked for the read, so it never opens the passkey prompt.
    expect(w.calls[0]).toMatchObject({ route: 'GET /v1/git-accounts/gh-leaves', init: { quiet: true } });
    await click(buttonNamed(root, 'Take back: Labels, pin and lock in acme/app'));
    await settle();
    expect(w.calls.at(-1)).toMatchObject({
      route: 'DELETE /v1/git-accounts/gh-leaves/:ask',
      init: { params: { ask: 'A12' } },
    });
    expect(linesOf(root)).toEqual([expect.stringContaining('birch')]);
  });

  it('a press that failed says so and leaves the line', async () => {
    const w = world([line()]);
    const root = await open(<Leaves client={w.client as never} />);
    w.refuse = true;
    await click(buttonNamed(root, 'Take back: Labels, pin and lock in acme/app'));
    await settle();
    expect(root.textContent).toContain('Not taken back.');
    expect(linesOf(root)).toHaveLength(1);
  });

  it('draws nothing while nothing stands, when it is over, and when it cannot be read', async () => {
    for (const leaves of [[], [line({ until: new Date(Date.now() - 1_000).toISOString() })]])
      expect((await open(<Leaves client={world(leaves).client as never} />)).textContent).toBe('');
    const refused = world([line()]);
    refused.refuse = true;
    expect((await open(<Leaves client={refused.client as never} />)).textContent).toBe('');
  });

  it('a line goes by itself when its time is over', async () => {
    useManualClock();
    const until = new Date(Date.now() + 60_000).toISOString();
    const root = await open(<Leaves client={world([line({ until })]).client as never} />);
    expect(linesOf(root)).toHaveLength(1);
    await settle(59_000);
    expect(linesOf(root)).toHaveLength(1);
    await settle(2_000);
    expect(linesOf(root)).toEqual([]);
  });

  it('reads again once a minute while something stands, so what was taken back elsewhere goes', async () => {
    useManualClock();
    const w = world([line({ until: new Date(Date.now() + 3_600_000).toISOString() })]);
    const root = await open(<Leaves client={w.client as never} />);
    expect(linesOf(root)).toHaveLength(1);
    w.leaves = [];
    await settle(61_000);
    await settle();
    expect(linesOf(root)).toEqual([]);
    const reads = w.calls.length;
    await settle(121_000);
    expect(w.calls).toHaveLength(reads);
  });

  it('reads again after the machine’s asks changed, once for many', async () => {
    useManualClock();
    const w = world([]);
    const root = await open(<Leaves client={w.client as never} />);
    w.leaves = [line({ until: new Date(Date.now() + 3_600_000).toISOString() })];
    w.changed();
    w.changed();
    await settle(6_000);
    await settle();
    expect(linesOf(root)).toHaveLength(1);
    expect(w.calls).toHaveLength(2);
  });

  it('above a message box stands only what this ferret may do', async () => {
    const Panel = createLeavesPanel(
      world([line(), line({ ask: 'A13', ferret: 'f-2', name: 'birch' })]).client as never,
    );
    const root = await open(<Panel subject="f-2" />);
    expect(linesOf(root)).toEqual([
      expect.stringMatching(/^GitHub allowed in acme\/app until \d+:\d\d [AP]MTake back$/u),
    ]);
    expect(root.textContent).not.toContain('Allowed for now');
    expect((await open(<Panel />)).textContent).toBe('');
    // On an item's page the box answers that item, so the line is not there.
    expect((await open(<Panel subject="f-2" {...{ item: 'A9' }} />)).textContent).toBe('');
    const Both = createLeavesPanel(world([line(), line({ ask: 'A13', row: 'work' })]).client as never);
    expect(linesOf(await open(<Both subject="f-1" />)).map(each => each?.split(' in ')[0])).toEqual([
      'Labels, pin and lock allowed',
      'Pull requests, issues and CI allowed',
    ]);
  });

  it('the GitHub page draws them above its rows', async () => {
    const root = await open(<GhPage client={world([line()]).client as never} />);
    const [first, second] = [...root.querySelectorAll('h4')].map(each => each.textContent);
    expect([first, second]).toEqual(['Allowed for now', 'Changes others can see']);
    expect(linesOf(root)).toHaveLength(1);
  });
});
