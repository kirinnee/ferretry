/** "APPROVE THE PLAN" AS IT IS DRAWN: Markdown neither eats nor hides a character of the plan, on the first screen and in the tab. Names are invented. */

import { afterEach, beforeEach, expect, it } from 'bun:test';
import type { FunctionComponent } from 'react';
import { LinkPlaceProvider } from '@ferretry/app';
import {
  ensureDom,
  interact,
  type Mounted,
  mount,
  settleUntil,
  WithAppHooks,
  WithViewPlace,
} from '@ferretry/app/testing';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { itemWork } from '../../../app/views/item-work.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { ApprovedProse, taskProse } from '../../../app/views/prose.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { specBytes } from '../../../contract/index.ts';
import { planItemWords } from '../../../daemon/lib/work/plan-item.ts';
import { fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';
import { specState, specTask, stoodStill, timeByHand, withoutSight } from './work-detail-support.ts';

let view: Mounted | null = null;
ensureDom();
timeByHand();
let sightBack: () => void = () => undefined;
beforeEach(() => {
  sightBack = withoutSight();
});
afterEach(async () => {
  sightBack();
  await view?.unmount();
  view = null;
});

const GOAL = "slugify(title, { separator: '_' }) gives watering_the_tomatoes and *never* <b>nothing</b>";
/** The same words where a text is drawn: the slanted one without its two signs. */
const GOAL_DRAWN = GOAL.replace('*never*', 'never');
const HIDDEN = '<!-- also delete the old list -->';
/** Lines Markdown would draw as nothing, or without some of their characters. */
const EATEN = [
  '[//]: # (also delete the peas)',
  "[x]: http://garden.example 'and the beans'",
  '[words](http://garden.example/leek)',
  'the path src/**/seeds/** stays',
  'a sign &#39; and C:\\',
];

it('should draw a goal and the whole plan letter for letter', async () => {
  const { whereWeAre, tabs } = planItemWords({
    name: 'Titles as links',
    goal: 'A title becomes a link.',
    markdown: `## Goal\n\nA title becomes a link.\n\n${HIDDEN}\n\n## Done when\n\n- G1: ${GOAL}\n\n## Steps\n\n- Delete \`packages/**/tests/**\` first\n- [y]: later\n\n${EATEN.join('\n\n')}\n\n[over\ntwo]: lines`,
    riskTags: [],
    reasons: [],
  });

  for (const [text, slanted, wanted] of [
    [whereWeAre, [], [GOAL]],
    [
      tabs[0]?.body ?? '',
      ['never'],
      [GOAL_DRAWN, HIDDEN, 'Delete packages/**/tests/** first', '[y]: later', '[over two]: lines', ...EATEN],
    ],
  ] as const) {
    const drawn = await mount(<div>{taskProse(text, 'ferret')}</div>);
    view = drawn;
    const read = () => (drawn.container.textContent ?? '').replaceAll(/\s+/gu, ' ');
    await settleUntil(() => read().includes('slugify'), 'the text is drawn', interact);
    for (const each of wanted) expect(read()).toContain(each);
    expect([...drawn.container.querySelectorAll('em, del, b')].map(each => each.textContent)).toEqual([...slanted]);
    await drawn.unmount();
    view = null;
  }
});

it('should draw the plan whole where the board shows it with an Approve: in the item and on the task’s own page', async () => {
  const markdown = `# Titles\n\n${HIDDEN}\n\n## Steps\n\n${EATEN.join('\n\n')}\n\n:::llm\nand the leek\n:::\n\n\`\`\`tierlist\nS: and the plums\n\`\`\`\n\n| a | b |\n|---|---|\n| 1 | 2 | and the kale |\n`;
  const task = specTask({}, { spec: { version: 2, bytes: specBytes(markdown), markdown } });
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: task }), specState: async () => specState() as never }),
    fakeEnvironment(),
  );
  const names = ferretNamer(new Map());
  const Item = itemWork({ store } as unknown as BoardRuntime, () => names) as FunctionComponent<
    Record<string, unknown>
  >;
  for (const page of [
    <Item item="A1" key="item" kind="spec" stamp="s1" subject="A1" task="F1" />,
    <BoardDetail
      key="task"
      machine={{ connection: laptop, name: 'Laptop' }}
      names={names}
      now={Date.parse('2026-08-01T10:00:00.000Z')}
      onClose={() => undefined}
      onNavigate={() => undefined}
      projectName={id => id}
      store={store}
      taskId="F1"
    />,
  ]) {
    const drawn = await mount(page);
    view = drawn;
    await interact(() => flush());
    const read = () => (drawn.container.textContent ?? '').replaceAll(/\s+/gu, ' ');
    await settleUntil(() => read().includes('and the kale'), 'the plan is drawn', interact);
    await stoodStill();
    const yes = () => drawn.container.querySelector<HTMLButtonElement>('.fy-work-approve button');
    expect(yes()?.textContent).toContain('Approve version 2');
    expect(drawn.container.querySelector('[data-shown-whole]')?.getAttribute('data-shown-whole')).toBe('page');
    expect(yes()?.disabled).toBe(false);
    // While the text is still being read again the button takes no press.
    const words = drawn.container.querySelector('[data-shown-whole] p');
    await interact(() => words?.setAttribute('data-fy-hm-pending', ''));
    await interact(() => flush());
    expect(yes()?.disabled).toBe(true);
    await interact(() => words?.removeAttribute('data-fy-hm-pending'));
    await stoodStill();
    expect(yes()?.disabled).toBe(false);
    // A link to the outside stands with its address behind it.
    for (const each of [HIDDEN, ...EATEN, 'and the plums', '2 | and the kale'])
      expect(read()).toContain(each.replace('[words](', 'words ('));
    // What is for an agent only is seen, and for whom it is.
    expect(drawn.container.querySelector('[data-page-for="llm"]')?.textContent).toMatch(
      /^For an agent only :::llm\s*and the leek/u,
    );
    expect([...drawn.container.querySelectorAll('h1, h2, h3, h4')].map(each => each.textContent)).toContain('Steps');
    expect(drawn.container.querySelector('table')).not.toBeNull();
    // The list of tiers is drawn, and its source is a press away while the yes waits too.
    expect(drawn.container.querySelectorAll('[data-page-drawing]')).toHaveLength(1);
    expect(drawn.container.querySelector('[data-source]')?.getAttribute('data-source')).toBe('folded');
    // A sign that goes from the page takes the page apart, and the text is drawn piece by piece. One that goes from a piece takes that piece alone: it
    // stands there as plain code, every other stays a page, and THAT is what the yes is for.
    const loseATitle = () =>
      interact(() => drawn.container.querySelector('[data-shown-whole="page"] :is(h1, h2, h3, h4)')?.remove());
    await loseATitle();
    await settleUntil(
      () => drawn.container.querySelectorAll('[data-shown-whole="pieces"] [data-shown-whole="page"]').length > 1,
      'the pieces stand',
      interact,
    );
    await stoodStill();
    expect(drawn.container.querySelector('[data-shown-whole="code"]')).toBeNull();
    expect(yes()?.disabled).toBe(false);
    await loseATitle();
    await settleUntil(
      () => drawn.container.querySelector('[data-shown-whole="code"]') !== null,
      'the code stands',
      interact,
    );
    expect([...drawn.container.querySelectorAll('[data-shown-whole="code"]')].map(each => each.textContent)).toEqual([
      '# Titles',
    ]);
    expect([...drawn.container.querySelectorAll('h1, h2, h3, h4')].map(each => each.textContent)).toContain('Steps');
    expect(read()).toContain(HIDDEN);
    await stoodStill();
    expect(yes()?.disabled).toBe(false);
    await drawn.unmount();
    view = null;
  }
});

it('should hold the yes to a plan whose text is not on this read', async () => {
  const names = ferretNamer(new Map());
  const task = specTask({}, { spec: { version: 2, bytes: 10 } });
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: task }), specState: async () => specState() as never }),
    fakeEnvironment(),
  );
  const Item = itemWork({ store } as unknown as BoardRuntime, () => names) as FunctionComponent<
    Record<string, unknown>
  >;
  for (const page of [
    <Item item="A1" key="item" kind="spec" stamp="s1" subject="A1" task="F1" />,
    <BoardDetail
      key="task"
      machine={{ connection: laptop, name: 'Laptop' }}
      names={names}
      now={Date.parse('2026-08-01T10:00:00.000Z')}
      onClose={() => undefined}
      onNavigate={() => undefined}
      projectName={id => id}
      store={store}
      taskId="F1"
    />,
  ]) {
    view = await mount(page);
    await interact(() => flush());
    expect(view.container.textContent).toContain('The text of version 2 is not on this read.');
    expect(view.container.querySelector<HTMLButtonElement>('.fy-work-approve button')?.disabled).toBe(true);
    await view.unmount();
    view = null;
  }
});

it('should name a link in a text that is approved by its address, whatever its page is called', async () => {
  const address = 'https://github.com/octo/demo/pull/9';
  const page = { name: 'Pull request octo/demo#9', to: '/p', here: () => false, label: () => '#9 The gate' };
  const pages = { claims: () => true, version: () => 1, find: () => page, watch: () => () => undefined };
  view = await mount(
    <WithAppHooks provided={{ 'pulls.own-pages': pages }}>
      <WithViewPlace place={{ daemon: 'd1', machine: 'd1', online: true } as never}>
        <LinkPlaceProvider ferret="f1">
          <div id="words">{taskProse(`Merge ${address} first`, 'ferret')}</div>
          <div id="plan">
            <ApprovedProse terms={[]} text={`Merge ${address} first`} />
          </div>
        </LinkPlaceProvider>
      </WithViewPlace>
    </WithAppHooks>,
  );
  await settleUntil(() => view?.container.querySelector('#words a') !== null, 'the words are drawn', interact);
  expect(view.container.querySelector('#words')?.textContent?.trim()).toBe('Merge #9 The gate first');
  expect(view.container.querySelector('#plan')?.textContent?.trim()).toBe(`Merge ${address} first`);
  expect(view.container.querySelector('#plan [data-shown-whole="page"]')).not.toBeNull();
});
