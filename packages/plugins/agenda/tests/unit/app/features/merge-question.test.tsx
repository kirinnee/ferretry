/** A waiting `gh pr merge` on the agenda: Merge is pressed on its card, "No" stays, and Yes comes back wherever the card cannot speak. */
import { afterEach, beforeEach, describe, expect, it } from 'bun:test';

import {
  ensureDom,
  installManualClock,
  interact,
  type ManualClock,
  type Mounted,
  ShellContext,
} from '@ferretry/app/testing';
import { MERGE_QUESTION_KEY, pullMark } from '@ferretry/core-asks/contract/v2';
import { AskPage } from '../../../../app/features/agenda/ask-page.tsx';
import {
  CARD_WAIT_MS,
  mergeQuestionOf,
  mergeWordsBeside,
  YES_SETTLE_MS,
} from '../../../../app/features/agenda/merge-question.tsx';
import { askWorld, full } from '../../../support/app/ask-world.ts';
import { boxSizes } from '../../../support/app/box-sizes.ts';
import { type Drawn, MERGE_KEY as KEY, MERGE_WHY as WHY, shellWithCard } from '../../../support/app/merge-box.tsx';
import { mountShell, spin, tableOf } from '../../../support/app/agenda-mount.tsx';
import { parkLongWaits } from '../../../support/app/park-long-waits.ts';

ensureDom();
parkLongWaits();

let mounted: Mounted | null = null;
let clock: ManualClock | undefined;
let restoreSizes: (() => void) | undefined;
/** The question's text fits the page here, so its end is in sight at once. */
beforeEach(() => {
  restoreSizes = boxSizes(100);
});
afterEach(async () => {
  restoreSizes?.();
  await mounted?.unmount();
  mounted = null;
  clock?.restore();
  clock = undefined;
});
const pass = async (milliseconds: number): Promise<void> => await interact(() => clock?.advance(milliseconds));

const answers = (root: ParentNode): HTMLButtonElement[] => [
  ...root.querySelectorAll<HTMLButtonElement>('.fy-ask-page__answers button'),
];
const labels = (root: ParentNode): string[] => answers(root).map(each => each.textContent ?? '');
const yesOf = (root: ParentNode): HTMLButtonElement | undefined =>
  answers(root).find(each => each.textContent === 'Yes');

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

  it('says it once: beside a card that shows the pull request stand who asks and how far a yes goes, then all of it', async () => {
    const drawn: Drawn[] = [];
    const root = await open({ title: 'Zoe wants to merge octo/demo#7' }, shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(false, true));
    const facts = (): HTMLElement | null => root.querySelector('.fy-ask-need__facts');
    expect(facts()?.firstElementChild?.textContent?.trim()).toBe(
      'Zoe wants to merge this. Your yes lets only this one merge through.',
    );
    // The checks still run: what a Yes does then stands beside it, and goes when they are through.
    await interact(() => drawn.at(-1)?.onStands(false, true, 'checks-running'));
    expect(facts()?.firstElementChild?.textContent).toContain(
      'It then merges at once, without waiting for the checks, unless GitHub requires them.',
    );
    expect(labels(root)).toEqual(expect.arrayContaining(['Merge anyway', 'No']));
    await interact(() => drawn.at(-1)?.onStands(false, true, 'checks-failed'));
    expect(facts()?.firstElementChild?.textContent).toContain('unless GitHub requires the failed check.');
    await interact(() => drawn.at(-1)?.onStands(true, true, 'ready'));
    expect(facts()?.firstElementChild?.textContent).not.toContain('It then merges');
    // What a yes lets through is never folded away: it is read to its end before the yes.
    for (const line of ['Sort the baskets', 'octo/demo#7', 'ferret-1'])
      expect(facts()?.querySelector('[data-read-to-end]')?.textContent).toContain(line);
    expect(labels(root)).toEqual(expect.arrayContaining(['Yes', 'No']));
    // The card cannot read GitHub any more: nothing else shows what a yes lets through, so the page says all of it again.
    await interact(() => drawn.at(-1)?.onStands(false, false));
    expect(facts()?.textContent).not.toContain('Your yes lets only this one merge through.');
    expect(facts()?.textContent).toContain('Sort the baskets');
    expect(facts()?.textContent).toContain('ferret-1');
  });

  it('a Yes that comes up where No was does nothing for half a second, and stays when the card turns ready', async () => {
    clock = installManualClock();
    const drawn: Drawn[] = [];
    const root = await open({}, shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(false));
    expect(yesOf(root)?.disabled).toBe(true);
    await pass(YES_SETTLE_MS - 1);
    expect(yesOf(root)?.disabled).toBe(true);
    await pass(1);
    expect(yesOf(root)?.disabled).toBe(false);
    const stood = labels(root);
    await interact(() => drawn.at(-1)?.onStands(true));
    expect(labels(root)).toEqual(stood);
    expect(yesOf(root)?.disabled).toBe(false);
  });

  it('a card that says nothing keeps Yes away for a few seconds only, and one that offers the merge for good', async () => {
    clock = installManualClock();
    const silent = await open({}, shellWithCard([]));
    await pass(CARD_WAIT_MS - 1);
    expect(labels(silent)).not.toContain('Yes');
    await pass(1);
    expect(labels(silent)).toContain('Yes');
    await mounted?.unmount();
    const drawn: Drawn[] = [];
    const offers = await open({}, shellWithCard(drawn));
    await interact(() => drawn.at(-1)?.onStands(true));
    await pass(CARD_WAIT_MS * 10);
    expect(labels(offers)).not.toContain('Yes');
    // The checks run again: the card offers nothing now.
    await interact(() => drawn.at(-1)?.onStands(false));
    expect(labels(offers)).toContain('Yes');
  });

  it('keeps Yes and No on a machine without Pull requests, or with it off', async () => {
    expect(labels(await open({}))).toEqual(expect.arrayContaining(['Yes', 'No']));
    await mounted?.unmount();
    expect(labels(await open({}, shellWithCard([], true)))).toEqual(expect.arrayContaining(['Yes', 'No']));
  });

  it('a box that another plugin offers is not drawn: Yes and No stay', async () => {
    const drawn: Drawn[] = [];
    expect(labels(await open({}, shellWithCard(drawn, false, 'added')))).toEqual(expect.arrayContaining(['Yes', 'No']));
    expect(drawn).toEqual([]);
  });

  it('a direct push, and anyone who only writes like Git accounts, keeps Yes and No and has no card', async () => {
    const ofAnother = { raiseKey: `${MERGE_QUESTION_KEY}${pullMark('octo/demo', 8)}x:once` };
    for (const over of [
      { raiseKey: 'push-press:x' },
      { raiser: 'gate' },
      { raiser: undefined, raisedBy: 'agent' },
      // The words name 7 and the question is about 8: no box, so 7 is never shown for a question about 8.
      ofAnother,
    ]) {
      const drawn: Drawn[] = [];
      const root = await open(over, shellWithCard(drawn));
      expect(drawn).toEqual([]);
      expect(labels(root), JSON.stringify(over)).toContain('Yes');
      await mounted?.unmount();
    }
  });
});

describe('mergeWordsBeside', () => {
  it('knows who asks from the title Git accounts writes, and leaves every other title alone', () => {
    expect(mergeWordsBeside('A ferret wants to merge octo/demo#7', WHY)).toEqual({
      line: 'A ferret wants to merge this. Your yes lets only this one merge through.',
    });
    // Words without the list are not Git accounts' own.
    expect(
      mergeWordsBeside('A ferret wants to merge octo/demo#7', 'Only this one merge goes through.'),
    ).toBeUndefined();
    expect(mergeWordsBeside('A merge by pushing to main', WHY)).toBeUndefined();
    expect(mergeWordsBeside('Zoe wants to merge octo/demo#7', undefined)).toBeUndefined();
    expect(mergeWordsBeside(undefined, WHY)).toBeUndefined();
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
