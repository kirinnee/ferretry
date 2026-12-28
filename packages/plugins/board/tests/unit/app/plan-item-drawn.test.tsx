/** "APPROVE THE PLAN" AS IT IS DRAWN: Markdown neither eats nor hides a character of the plan, on the first screen and in the tab. Names are invented. */

import { afterEach, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { ferretNamer } from '../../../app/lib/board-present.ts';
import { DaemonBoardStore } from '../../../app/lib/board-store.ts';
import { itemWork } from '../../../app/views/item-work.tsx';
import { BoardDetail } from '../../../app/views/detail/board-detail.tsx';
import { taskProse } from '../../../app/views/prose.tsx';
import type { BoardRuntime } from '../../../app/views/runtime.ts';
import { specBytes } from '../../../contract/index.ts';
import { planItemWords } from '../../../daemon/lib/work/plan-item.ts';
import { fakeEnvironment, fakePort, flush, laptop } from './board-support.ts';
import { specState, specTask } from './work-detail-support.ts';

let view: Mounted | null = null;
ensureDom();
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const GOAL = "slugify(title, { separator: '_' }) gives watering_the_tomatoes and *never* <b>nothing</b>";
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

  for (const [text, wanted] of [
    [whereWeAre, [GOAL]],
    [
      tabs[0]?.body ?? '',
      [GOAL, HIDDEN, 'Delete packages/**/tests/** first', '[y]: later', '[over two]: lines', ...EATEN],
    ],
  ] as const) {
    const drawn = await mount(<div>{taskProse(text)}</div>);
    view = drawn;
    const read = () => (drawn.container.textContent ?? '').replaceAll(/\s+/gu, ' ');
    await settleUntil(() => read().includes('slugify'), 'the text is drawn', interact);
    for (const each of wanted) expect(read()).toContain(each);
    expect(drawn.container.querySelectorAll('em, del, b')).toHaveLength(0);
    await drawn.unmount();
    view = null;
  }
});

it('should draw the plan whole where the board shows it with an Approve: in the item and on the task’s own page', async () => {
  const markdown = `# Titles\n\n${HIDDEN}\n\n## Steps\n\n${EATEN.join('\n\n')}\n\n:::llm\nand the leek\n:::\n\n\`\`\`mermaid\n%% and the plums\n\`\`\`\n\n| a | b |\n|---|---|\n| 1 | 2 | and the kale |\n`;
  const task = specTask({}, { spec: { version: 2, bytes: specBytes(markdown), markdown } });
  const store = new DaemonBoardStore(
    fakePort({ card: async () => ({ card: task }), specState: async () => specState() as never }),
    fakeEnvironment(),
  );
  const names = ferretNamer(new Map());
  const Item = itemWork({ store } as unknown as BoardRuntime, () => names);
  for (const page of [
    <Item item="A1" key="item" kind="spec" stamp="s1" subject="A1" task="F1" />,
    <BoardDetail
      key="task"
      machine={{ connection: laptop, name: 'Laptop' }}
      names={names}
      now={Date.parse('2026-08-01T10:00:00.000Z')}
      onClose={() => undefined}
      onNavigate={() => undefined}
      phone
      projectName={id => id}
      siblings={[]}
      store={store}
      taskId="F1"
    />,
  ]) {
    const drawn = await mount(page);
    view = drawn;
    await interact(() => flush());
    const read = () => (drawn.container.textContent ?? '').replaceAll(/\s+/gu, ' ');
    await settleUntil(() => read().includes('and the kale'), 'the plan is drawn', interact);
    expect(read()).toContain('Approve version 2');
    for (const each of [HIDDEN, ...EATEN, ':::llm and the leek :::', 'mermaid', '%% and the plums', '2 | and the kale'])
      expect(read()).toContain(each);
    expect([...drawn.container.querySelectorAll('h1, h2, h3, h4')].map(each => each.textContent)).toContain('Steps');
    expect(drawn.container.querySelector('table')).not.toBeNull();
    await drawn.unmount();
    view = null;
  }
});
