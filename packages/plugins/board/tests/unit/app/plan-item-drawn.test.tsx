/** "APPROVE THE PLAN" AS IT IS DRAWN: Markdown neither eats nor hides a character of the plan, on the first screen and in the tab. Names are invented. */

import { afterEach, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount, settleUntil } from '@ferretry/app/testing';
import { taskProse } from '../../../app/views/prose.tsx';
import { planItemWords } from '../../../daemon/lib/work/plan-item.ts';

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
