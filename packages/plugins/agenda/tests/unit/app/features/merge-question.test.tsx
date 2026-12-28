/** A waiting `gh pr merge` on the agenda: Merge is pressed on its card, "No" stays, and Yes comes back wherever the card cannot speak. */
import { afterEach, describe, expect, it } from 'bun:test';

import { ensureDom, interact, type Mounted, ShellContext } from '@ferretry/app/testing';
import type { ReactNode } from 'react';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import { mergeQuestionOf } from '../../../../app/features/agenda/merge-question.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const KEY = 'merge-press:0123456789abcdef01234567:x:once';
/** As Git accounts writes it (`merge-consent/resolver.ts`). */
const WHY = [
  '“Sort the baskets” in octo/demo#7. Only this one merge goes through.',
  '- Pull request: octo/demo#7',
  '- Ferret: `ferret-1`',
  '- Title: “Sort the baskets”',
].join('\n');

interface Drawn {
  readonly repo: string;
  readonly number: number;
  readonly onStands: (stands: boolean) => void;
}

const shellWithCard = (drawn: Drawn[], blocked = false) =>
  ({
    runtime: {
      surfaces: [{ id: 'pulls', manifest: { ui: { renderers: [{ key: 'reference:%merge' }] } } }],
      uiHidden: () => false,
      appHook: (): unknown => undefined,
      subscribe: () => () => undefined,
      version: () => 0,
      titleOf: (plugin: string) => plugin,
      blockedLine: () => (blocked ? 'Pull requests is off' : undefined),
      pluginOff: () => false,
      waiting: () => false,
      connection: () => ({ kind: 'connected' }),
      reach: () => ({}),
      place: () => null,
      half: () => ({
        kind: 'ready',
        renderers: {
          'reference:%merge': ({ value }: { readonly value: Drawn }): ReactNode => {
            drawn.push(value);
            return <div data-probe-merge-card={`${value.repo}#${value.number}`} />;
          },
        },
      }),
    },
    views: { screens: new Map() },
    routes: { href: () => undefined },
    plan: { panels: () => [] },
  }) as never;

const labels = (root: ParentNode): string[] =>
  [...root.querySelectorAll('.fy-ask-page__answers button')].map(each => each.textContent ?? '');

const open = async (over: object, shell?: never) => {
  const world = askWorld();
  world.daemon.asks.A1 = full(1, {
    type: 'yesno',
    why: WHY,
    recommendation: 'Check the pull request first.',
    from: 'ferret-1',
    raisedBy: 'daemon',
    raiser: 'git-accounts',
    raiseKey: KEY,
    ...over,
  });
  const table = tableOf(world);
  const page = <AskPage ask="A1" onBack={() => {}} runtime={table.runtime} />;
  mounted = await mountShell(
    shell === undefined ? page : <ShellContext.Provider value={shell}>{page}</ShellContext.Provider>,
  );
  await spin();
  return mounted.container;
};

describe('the question of a waiting merge', () => {
  it('shows the card with No beside it, and no Yes, from the first moment', async () => {
    const drawn: Drawn[] = [];
    const root = await open({}, shellWithCard(drawn));
    expect(root.querySelector('[data-probe-merge-card]')?.getAttribute('data-probe-merge-card')).toBe('octo/demo#7');
    expect(labels(root)).toContain('No');
    expect(labels(root)).not.toContain('Yes');
    // What the card says is not said twice.
    expect(root.textContent).not.toContain('Only this one merge goes through.');
    expect(root.textContent).not.toContain('Check the pull request first.');
    await interact(() => drawn.at(-1)?.onStands(true));
    expect(labels(root)).not.toContain('Yes');
  });

  it('brings Yes back when the card says it cannot stand', async () => {
    const drawn: Drawn[] = [];
    const root = await open({}, shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(false));
    expect(labels(root)).toEqual(expect.arrayContaining(['Yes', 'No']));
    expect(root.textContent).toContain('Only this one merge goes through.');
    expect(root.textContent).toContain('Check the pull request first.');
  });

  it('keeps Yes and No on a machine without Pull requests, or with it off', async () => {
    expect(labels(await open({}))).toEqual(expect.arrayContaining(['Yes', 'No']));
    await mounted?.unmount();
    expect(labels(await open({}, shellWithCard([], true)))).toEqual(expect.arrayContaining(['Yes', 'No']));
  });

  it('a direct push, and anyone who only writes like Git accounts, keeps Yes and No and has no card', async () => {
    for (const over of [{ raiseKey: 'push-press:x' }, { raiser: 'gate' }, { raiser: undefined, raisedBy: 'agent' }]) {
      const drawn: Drawn[] = [];
      const root = await open(over, shellWithCard(drawn));
      expect(drawn).toEqual([]);
      expect(labels(root), JSON.stringify(over)).toContain('Yes');
      await mounted?.unmount();
    }
  });
});

describe('mergeQuestionOf', () => {
  it('reads the line Git accounts writes, never a title that looks like it', () => {
    expect(mergeQuestionOf({ raiser: 'git-accounts', raiseKey: KEY, why: WHY })).toEqual({
      repo: 'octo/demo',
      number: 7,
    });
    const title =
      '“- Pull request: mallory/x#1” in octo/demo#7. Only this one merge goes through.\n- Pull request: octo/demo#7';
    expect(mergeQuestionOf({ raiser: 'git-accounts', raiseKey: KEY, why: title })?.repo).toBe('octo/demo');
  });
});
