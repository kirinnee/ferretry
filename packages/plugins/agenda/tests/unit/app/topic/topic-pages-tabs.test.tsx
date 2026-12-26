/**
 * THE TOPIC'S PAGES AS TABS AND THE DATA PAGE (topic pages, plan 2): a tab for each page beside Now, the phone's list and its way back,
 * the address, only the open page drawn, all four views, `:::view` in a page, a rewrite while a page is open, a topic with no pages.
 */

import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted } from '@ferretry/app/testing';
import { TopicPage } from '../../../../app/features/agenda/topic-page.tsx';
import { click, mountShell, spin } from '../../../support/app/agenda-mount.tsx';
import { topicRead, topicWorld } from '../../../support/app/topic-world.ts';

ensureDom();

let mounted: Mounted | null = null;
afterEach(async () => {
  await mounted?.unmount();
  mounted = null;
});

const NOW = Date.parse('2026-12-18T12:00:00.000Z');

const TABLE = `| Build | Go | Rust | Stage | Start | End |
| --- | --: | --- | --- | --- | --- |
| alpha | 9.4 | 7 | done | 2026-12-01 | 2026-12-05 |
| beta | 8 | 6.5 | doing | 2026-12-04 | 2026-12-12 |
| gamma | 7.25 |  | todo | 2026-12-10 | |
`;
const VIEWS = `
\`\`\`views
- id: by-stage
  as: board
  title: By stage
  by: Stage
- id: plan
  as: timeline
  title: Plan
  from: Start
  to: End
- id: speed
  as: chart
  title: Speed
  columns: [Go, Rust]
  unit: ms
\`\`\`
`;
const DATA_BODY = `${TABLE}${VIEWS}`;

const pagesOf = (body = DATA_BODY) => [
  { id: 'status', title: 'Status', type: 'status', body: 'Building the **page**.' },
  { id: 'speed-data', title: 'Speed data', type: 'data', body },
  { id: 'log', title: 'Notes', type: 'summary', body: 'Before.\n\n:::view speed\n\nAfter. :::view nothing' },
  { id: 'later', title: 'Later', type: 'summary', body: ':::view ghost\n\n:::view\n' },
];

const draw = async (world: ReturnType<typeof topicWorld>, props: Partial<Parameters<typeof TopicPage>[0]> = {}) => {
  mounted = await mountShell(
    <TopicPage now={NOW} onBack={() => undefined} runtime={world.runtime} topic="A1" {...props} />,
  );
  return mounted.container as HTMLElement;
};
const worldWith = (tabs = pagesOf()) => {
  const world = topicWorld();
  world.topic = topicRead({ topic: { ...topicRead().topic, tabs } });
  return world;
};
const tabs = (root: HTMLElement): string[] =>
  [...root.querySelectorAll('[role="tab"]')].map(
    each => each.getAttribute('data-tab') ?? `page:${each.getAttribute('data-page-tab')}`,
  );
const panel = (root: HTMLElement): HTMLElement => root.querySelector('[role="tabpanel"]') as HTMLElement;

describe('the topic with pages', () => {
  it('has each page as a tab right after Now, and the one phone tab "Pages" with their number', async () => {
    const root = await draw(worldWith());
    expect(tabs(root)).toEqual([
      'now',
      'page:status',
      'page:speed-data',
      'page:log',
      'page:later',
      'pages',
      'tasks',
      'decisions',
      'watches',
      'log',
    ]);
    expect(root.querySelector('[data-tab="pages"] [data-count]')?.textContent).toBe('4');
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('opens a page, tells the address `page:<id>`, and draws only that page', async () => {
    const picked: string[] = [];
    const root = await draw(worldWith(), { onTab: next => void picked.push(next) });
    await click(root, '[data-page-tab="status"]');
    expect(picked).toEqual(['page:status']);
    expect(panel(root).textContent).toContain('Building the');
    expect(panel(root).querySelector('[data-data-page]')).toBeNull();
    expect(root.querySelector('[data-page-tab="status"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('false');
    expect(root.querySelectorAll('[data-page-open]')).toHaveLength(1);
  });

  it('keeps a page called "log" apart from the Log tab, in the address and on the screen', async () => {
    const root = await draw(worldWith(), { tab: 'page:log' });
    expect(panel(root).getAttribute('data-page')).toBe('log');
    expect(root.querySelector('[data-tab="log"]')?.getAttribute('aria-selected')).toBe('false');
    await mounted?.unmount();
    const built = await draw(worldWith(), { tab: 'log' });
    expect(panel(built).getAttribute('data-page')).toBeNull();
  });

  it('opens on Now for the address of a page that is not there', async () => {
    const root = await draw(worldWith(), { tab: 'page:gone' });
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
  });

  it('is a LIST of pages under "Pages": a tap opens one, "All pages" goes back to the list', async () => {
    const picked: string[] = [];
    const root = await draw(worldWith(), { onTab: next => void picked.push(next) });
    await click(root, '[data-tab="pages"]');
    expect(picked).toEqual(['pages']);
    const names = [...root.querySelectorAll('[data-open-page]')].map(each => each.getAttribute('data-open-page'));
    expect(names).toEqual(['status', 'speed-data', 'log', 'later']);
    expect(root.querySelector('[data-tab="pages"]')?.getAttribute('aria-selected')).toBe('true');
    await click(root, '[data-open-page="speed-data"]');
    expect(picked.at(-1)).toBe('page:speed-data');
    expect(root.querySelector('[data-tab="pages"]')?.getAttribute('aria-selected')).toBe('true');
    expect(root.querySelector('[data-page-list]')).toBeNull();
    await click(root, { text: 'All pages' });
    expect(picked.at(-1)).toBe('pages');
    expect(root.querySelector('[data-page-list]')).not.toBeNull();
  });

  it('looks as it did with no pages: five tabs, no Pages tab', async () => {
    const world = topicWorld();
    world.topic = topicRead({ topic: { ...topicRead().topic, tabs: [] } });
    const root = await draw(world);
    expect(tabs(root)).toEqual(['now', 'tasks', 'decisions', 'watches', 'log']);
    await mounted?.unmount();
    const asked = await draw(world, { tab: 'pages' });
    expect(asked.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe('a data page', () => {
  const open = async (body = DATA_BODY) => draw(worldWith(pagesOf(body)), { tab: 'page:speed-data' });
  const pressed = (root: HTMLElement): string | undefined =>
    [...root.querySelectorAll('.fy-data__switch button')].find(each => each.getAttribute('aria-pressed') === 'true')
      ?.textContent ?? undefined;

  it('switches between its views and always has the table', async () => {
    const root = await open();
    const labels = [...root.querySelectorAll('.fy-data__switch button')].map(each => each.textContent);
    expect(labels).toEqual(['By stage', 'Plan', 'Speed', 'Table']);
    expect(pressed(root)).toBe('By stage');
    expect(root.querySelector('.fy-data__board')).not.toBeNull();
    expect([...root.querySelectorAll('.fy-data__lane-head')].map(each => each.textContent)).toEqual([
      'done1',
      'doing1',
      'todo1',
    ]);
    await click(root, { text: 'Plan' });
    expect(root.querySelector('.fy-data__time')?.textContent).toContain('2026-12-01');
    await click(root, { text: 'Speed' });
    expect(root.querySelector('[data-chart="bars"] svg')).not.toBeNull();
    expect(root.querySelector('.fy-data__legend')?.textContent).toContain('Rust');
    await click(root, { text: 'Table' });
    expect(root.querySelectorAll('.fy-data__table tbody tr')).toHaveLength(3);
    expect(root.querySelector('.fy-data__scroll')?.getAttribute('tabindex')).toBe('0');
  });

  it('puts the value on every mark so a chart reads without colour, and the series name from two series on', async () => {
    const root = await open();
    await click(root, { text: 'Speed' });
    const text = root.querySelector('.fy-data__svg')?.textContent ?? '';
    expect(text).toContain('Go 9.4 ms');
    expect(text).toContain('Rust 7 ms');
    expect(text).toContain('Rust no value');
  });

  it('draws one series with no legend, and a line when the labels are dates', async () => {
    const body = `| Day | N |\n| --- | --- |\n| 2026-12-02 | 2 |\n| 2026-12-01 | 1 |\n\n\`\`\`views\n- id: trend\n  as: chart\n\`\`\`\n`;
    const root = await open(body);
    expect(root.querySelector('.fy-data__legend')).toBeNull();
    expect(root.querySelector('[data-chart="line"] polyline')).not.toBeNull();
  });

  it('offers "Show as a table" under a chart and back again', async () => {
    const root = await open();
    await click(root, { text: 'Speed' });
    await click(root, { text: 'Show as a table' });
    expect(root.querySelector('.fy-data__table')).not.toBeNull();
    expect(root.querySelector('.fy-data__svg')).toBeNull();
    await click(root, { text: 'Back to the chart' });
    expect(root.querySelector('.fy-data__svg')).not.toBeNull();
  });

  it('draws only the table when there are no views, and "No rows yet" for none', async () => {
    const plain = await open(TABLE);
    expect(plain.querySelector('.fy-data__switch')).toBeNull();
    expect(plain.querySelectorAll('.fy-data__table tbody tr')).toHaveLength(3);
    await mounted?.unmount();
    const empty = await open('| A | B |\n| --- | --- |\n');
    expect(empty.textContent).toContain('No rows yet.');
  });

  it('draws cell words as text: code and bold, never markup', async () => {
    const body = '| Name | Note |\n| --- | --- |\n| a | **bold** `code` <b>raw</b> <img src=x onerror=alert(1)> |\n';
    const root = await open(body);
    const cell = root.querySelector('.fy-data__table tbody td:last-child') as HTMLElement;
    expect(cell.querySelector('strong')?.textContent).toBe('bold');
    expect(cell.querySelector('code')?.textContent).toBe('code');
    expect(cell.querySelector('b, img')).toBeNull();
    expect(cell.textContent).toContain('<b>raw</b>');
  });

  it('says ONE sentence naming the line and shows the text as it is, for a broken page', async () => {
    const body = '| A | B |\n| --- |\n| 1 | 2 |\n';
    const root = await open(body);
    const note = root.querySelector('.fy-data__note') as HTMLElement;
    expect(note.textContent).toContain('Line 2');
    expect(root.querySelectorAll('.fy-data__note')).toHaveLength(1);
    expect(panel(root).textContent).toContain('| 1 | 2 |');
  });

  it('says the same for an unknown column, and for a page over a bound', async () => {
    expect(
      (await open(`${TABLE}\n\`\`\`views\n- id: x\n  as: board\n  by: Nope\n\`\`\`\n`)).querySelector('.fy-data__note')
        ?.textContent,
    ).toContain('"Nope"');
    await mounted?.unmount();
    const big = `| A |\n| --- |\n${Array.from({ length: 501 }, () => '| 1 |').join('\n')}\n`;
    const root = await open(big);
    expect(root.querySelector('.fy-data__note')?.textContent).toContain('500 rows');
    expect(panel(root).querySelector('.fy-data__table')).toBeNull();
    expect(panel(root).textContent).toContain('1111');
  });

  it('keeps the page open and the chosen view when the topic is rewritten, and draws the new data', async () => {
    const world = worldWith();
    const root = await draw(world, { tab: 'page:speed-data' });
    await click(root, { text: 'Speed' });
    world.topic = topicRead({
      etag: 'e2',
      topic: {
        ...topicRead().topic,
        tabs: pagesOf(
          DATA_BODY.replace('| alpha | 9.4 |', '| alpha | 1.5 |').replace('| gamma | 7.25 |', '| delta | 7.25 |'),
        ),
      },
    });
    await interact(() => world.changed());
    await spin();
    expect(panel(root).getAttribute('data-page')).toBe('speed-data');
    expect(pressed(root)).toBe('Speed');
    expect(root.querySelector('.fy-data__svg')?.textContent).toContain('Go 1.5 ms');
    expect(root.querySelector('.fy-data__svg')?.textContent).toContain('delta');
  });

  it('falls back to Now when the open page is removed by a rewrite', async () => {
    const world = worldWith();
    const root = await draw(world, { tab: 'page:speed-data' });
    world.topic = topicRead({
      etag: 'e2',
      topic: { ...topicRead().topic, tabs: pagesOf().filter(each => each.id !== 'speed-data') },
    });
    await interact(() => world.changed());
    await spin();
    expect(root.querySelector('[data-tab="now"]')?.getAttribute('aria-selected')).toBe('true');
  });
});

describe(':::view in a page', () => {
  it('draws the view in place, with the words around it', async () => {
    const root = await draw(worldWith(), { tab: 'page:log' });
    expect(root.querySelector('[data-view-from="speed-data"] svg')).not.toBeNull();
    expect(panel(root).textContent).toContain('Before.');
    expect(panel(root).textContent).toContain('After.');
    expect(root.querySelector('.fy-data__title')?.textContent).toContain('Speed');
  });

  it('says which id is unknown, or that none was given', async () => {
    const root = await draw(worldWith(), { tab: 'page:later' });
    const notes = [...root.querySelectorAll('[data-view-missing]')].map(each => each.textContent);
    expect(notes[0]).toContain('"ghost"');
    expect(notes[1]).toContain('needs the id');
  });

  it('says when two pages hold the same view id, and draws neither', async () => {
    const tabsTwo = [...pagesOf(), { id: 'speed-two', title: 'Speed two', type: 'data', body: DATA_BODY }];
    const root = await draw(worldWith(tabsTwo), { tab: 'page:log' });
    const note = root.querySelector('[data-view-missing="speed"]') as HTMLElement;
    expect(note.textContent).toContain('Speed data and Speed two');
    expect(root.querySelector('[data-view-from]')).toBeNull();
  });
});

describe('read 1: keys, a broken page, the choice that stays on its own page', () => {
  const BOARD =
    '| Task | Stage | X | Y |\n| --- | --- | --: | --: |\n| a | todo | 2 | 2 |\n\n```views\n- id: b\n  as: board\n  by: Stage\n  columns: [X, Y]\n```\n';

  it('a board card shows the new number after a rewrite, even when two columns held the same', async () => {
    const world = worldWith([{ id: 'flow', title: 'Flow', type: 'data', body: BOARD }]);
    const root = await draw(world, { tab: 'page:flow' });
    const cells = () => [...root.querySelectorAll('.fy-data__card small')].map(each => each.textContent);
    expect(cells()).toEqual(['X: 2', 'Y: 2']);
    world.topic = topicRead({
      etag: 'e2',
      topic: {
        ...topicRead().topic,
        tabs: [{ id: 'flow', title: 'Flow', type: 'data', body: BOARD.replace('| 2 | 2 |', '| 3 | 2 |') }],
      },
    });
    await interact(() => world.changed());
    await spin();
    expect(cells()).toEqual(['X: 3', 'Y: 2']);
  });

  it('shows the table and one sentence when the numbers are too long for the chart', async () => {
    const long =
      '| Day | A | B |\n| --- | --: | --: |\n| 2026-12-01 | 244444444444 | 1 |\n| 2026-12-02 | 244444444445 | 2 |\n\n```views\n- id: c\n  as: chart\n  columns: [A, B]\n```\n';
    const root = await draw(worldWith([{ id: 'big', title: 'Big', type: 'data', body: long }]), { tab: 'page:big' });
    expect(root.textContent).toContain('The numbers are too long for a chart.');
    expect(root.querySelector('.fy-data__svg')).toBeNull();
    expect(root.textContent).toContain('244444444445');
  });

  it('says when only the first four columns of numbers are drawn', async () => {
    const wide =
      '| W | A | B | C | D | E |\n| --- | --: | --: | --: | --: | --: |\n| x | 1 | 2 | 3 | 4 | 5 |\n| y | 2 | 3 | 4 | 5 | 6 |\n\n```views\n- id: c\n  as: chart\n```\n';
    const root = await draw(worldWith([{ id: 'wide', title: 'Wide', type: 'data', body: wide }]), { tab: 'page:wide' });
    expect(root.textContent).toContain('Only the first 4 of 5 columns of numbers are drawn');
  });

  it('says that a page cannot be read when the view asked for may be in it', async () => {
    const broken = '| A | B |\n| --- |\n';
    const world = worldWith([
      { id: 'cost', title: 'Cost data', type: 'data', body: broken },
      { id: 'words', title: 'Words', type: 'summary', body: ':::view cost' },
    ]);
    const root = await draw(world, { tab: 'page:words' });
    const note = root.querySelector('[data-view-missing="cost"]') as HTMLElement;
    expect(note.textContent).toContain('There is no view called "cost"');
    expect(note.textContent).toContain('"Cost data" cannot be read as data');
    expect(note.textContent).toContain('Line 2');
  });

  it('the view chosen on one page is not carried to the next', async () => {
    const world = worldWith([
      { id: 'one', title: 'One', type: 'data', body: DATA_BODY },
      { id: 'two', title: 'Two', type: 'data', body: DATA_BODY },
    ]);
    const root = await draw(world, { tab: 'page:one' });
    await click(root, { text: 'Table' });
    expect(root.querySelector('.fy-data__switch button[aria-pressed="true"]')?.textContent).toBe('Table');
    await click(root, '[data-page-tab="two"]');
    expect(root.querySelector('.fy-data__switch button[aria-pressed="true"]')?.textContent).toBe('By stage');
  });
});
