/** The documents of a task, made from what it holds, and the one view that draws them. Every word is invented. */
import { afterEach, describe, expect, it } from 'bun:test';
import { ensureDom, interact, type Mounted, mount } from '@ferretry/app/testing';
import { specBytes } from '../../../contract/index.ts';
import { discoveryText, plansText, resultText } from '../../../app/lib/task-documents.ts';
import { WorkDocument } from '../../../app/views/detail/work-document.tsx';
import { boardTask } from './board-support.ts';
import { CREATED, specTask, TRIAGE } from './work-detail-support.ts';

ensureDom();
let view: Mounted | null = null;
afterEach(async () => {
  await view?.unmount();
  view = null;
});

const withSpec = (markdown: string) => specTask({}, { spec: { version: 1, bytes: specBytes(markdown), markdown } });
const finding = (discovery: unknown) =>
  boardTask('F1', { work: { kind: 'make', stage: 'spec', triage: TRIAGE, discovery } });
const note = (seq: number, text: string) => ({ seq, at: CREATED.at, actor: CREATED.actor, type: 'note', text });

describe('the plans', () => {
  it('are the parts a spec splits into, with the tasks made from them; work in one piece has none', () => {
    const task = withSpec(
      '# Kettle\n\n## Goal\n\nHot water.\n\n## Plans\n\n- the lid\n- the handle\n\n## Risk\n\nNone.\n',
    );
    expect(plansText(task, [])).toBe('## The parts\n\n- the lid\n- the handle\n');
    expect(plansText(task, [{ task: { id: 'F2', title: 'The lid' }, laneName: 'Doing' }])).toContain(
      '## The tasks made from them\n\n- &F2 The lid · Doing\n',
    );
    expect(plansText(withSpec('# Kettle\n\n## Goal\n\nHot water.\n'), [])).toBeNull();
    expect(plansText(boardTask('F1'), [])).toBeNull();
  });

  it('keep a block with its marks, and leave out a remark as before', () => {
    const block = '```mermaid\nflowchart LR\n  %% <!-- in the block -->\n  a --> b\n```';
    expect(
      plansText(withSpec(`# Kettle\n\n## Plans\n\n- the lid <!-- of tin -->\n\n${block}\n\n## Risk\n\nNone.\n`), []),
    ).toBe(`## The parts\n\n- the lid \n\n${block}\n`);
  });
});

describe('the discovery', () => {
  it('says how it ended, what it settled and what is still open', () => {
    const text = discoveryText(
      finding({
        outcome: { outcome: 'clear' },
        assumptions: [
          { text: 'water is there', blocking: true, status: 'settled' },
          { text: 'the lid fits', blocking: true, status: 'open' },
          { text: 'blue is liked', blocking: false, status: 'open' },
        ],
      }),
    );
    expect(text).toContain('## How it ended\n\nClear: everything that had to be known is known.');
    expect(text).toContain('## What was looked into\n\n- what is there today');
    expect(text).toContain('## Settled\n\n- water is there');
    expect(text).toContain('## Still open\n\n- the lid fits (the work waits for this)\n- blue is liked');
  });

  it('says what was learned and what can be done next when there was no clear answer, which tasks it was split into, and that it still runs', () => {
    const unclear = discoveryText(
      finding({
        outcome: { outcome: 'inconclusive', learned: 'Two kettles are alike.', options: ['widen-bound', 'park'] },
        assumptions: [],
      }),
    );
    expect(unclear).toContain('It ended without a clear answer.');
    expect(unclear).toContain('## What was learned\n\nTwo kettles are alike.');
    expect(unclear).toContain('- look longer or wider\n- put it aside for now');
    expect(discoveryText(finding({ outcome: { outcome: 'fanned-out', children: ['F7'] }, assumptions: [] }))).toContain(
      '- &F7',
    );
    const running = discoveryText(finding({ outcome: null, assumptions: [] }));
    expect(running).toContain('## Where it stands\n\nIt is still running.');
    expect(running).not.toContain('How it ended');
    expect(discoveryText(boardTask('F1'))).toBeNull();
  });

  it('never says that one still runs whose task has ended, though nobody closed its record', () => {
    const ended = (kind: string, stage: string) =>
      discoveryText(
        boardTask('F1', {
          work: {
            kind,
            stage,
            discovery: { outcome: null, assumptions: [{ text: 'the plug fits', blocking: false }] },
          },
        }),
      );
    for (const stage of ['built', 'proven', 'done'])
      expect(ended('find-out', stage)).toContain('It is done. What was found stands in its History.');
    expect(ended('make', 'done')).toContain('It ended without an answer.');
    for (const stage of ['superseded', 'dropped', 'failed'])
      expect(ended('find-out', stage)).toContain('It ended without an answer.');
    for (const stage of ['work', 'parked', 'stalled'])
      expect(ended('find-out', stage)).toContain('It is still running.');
  });

  it('begins with the answer', () => {
    const answer = { text: 'The lid lets the steam out.\n', at: CREATED.at, by: 'owner' };
    const answered = discoveryText(
      boardTask('F1', {
        work: {
          kind: 'find-out',
          stage: 'done',
          answer,
          discovery: { outcome: { outcome: 'clear' }, assumptions: [] },
        },
      }),
    );
    expect(answered).toStartWith('## The answer\n\nThe lid lets the steam out.\n\n## How it ended');
    const later = [{ text: 'The plug is loose too.', at: CREATED.at, by: 'owner' }];
    expect(
      discoveryText(boardTask('F1', { work: { kind: 'find-out', stage: 'done', answer: { ...answer, later } } })),
    ).toBe(
      '## The answer\n\nThe lid lets the steam out.\n\n## Added after the yes to its design\n\nThe plug is loose too.\n',
    );
    // The answer is all it needs: no record of its own, or one that was never closed, and it does not say that it still runs.
    expect(discoveryText(boardTask('F1', { work: { kind: 'find-out', stage: 'done', answer } }))).toBe(
      '## The answer\n\nThe lid lets the steam out.\n',
    );
    const never = { outcome: null, assumptions: [] };
    expect(
      discoveryText(boardTask('F1', { work: { kind: 'find-out', stage: 'done', answer, discovery: never } })),
    ).not.toContain('still running');
  });

  it('is not there for work that never looked into anything: its empty record is no discovery; a Discovery at work says it runs', () => {
    const work = {
      stage: 'work',
      triage: {
        ...TRIAGE,
        clarity: { ...TRIAGE.clarity, answers: { ...TRIAGE.clarity.answers, placeKnown: true } },
        discovery: null,
        assumptions: [],
      },
      discovery: { outcome: null, assumptions: [] },
    };
    for (const kind of ['make', 'act', 'watch'])
      expect(discoveryText(boardTask('F1', { work: { ...work, kind } }))).toBeNull();
    expect(discoveryText(boardTask('F1', { work: { ...work, kind: 'find-out' } }))).toContain('It is still running.');
  });
});

describe('the result', () => {
  const progress = { now: '', doneSoFar: 'The lid is on.', next: '' };
  it('is what the ferret finished with, the newest time, then what its status says was done', () => {
    const task = boardTask('F1', {
      progress,
      work: { kind: 'make', stage: 'done' },
      history: [CREATED, note(2, 'done: a first try'), note(3, 'done: It boils in a minute.'), note(4, 'a later word')],
    });
    expect(resultText(task)).toBe('## What came out\n\nIt boils in a minute.\n\n## What was done\n\nThe lid is on.\n');
  });

  it('is not there while the task is at work, and never says the same words twice', () => {
    expect(resultText(boardTask('F1', { progress }))).toBeNull();
    const same = boardTask('F1', {
      progress,
      work: { kind: 'make', stage: 'built' },
      history: [CREATED, note(2, 'done: The lid is on.')],
    });
    expect(resultText(same)).toBe('## What came out\n\nThe lid is on.\n');
  });
});

describe('the document view', () => {
  const pages = [
    { id: 'why', title: 'Why', markdown: 'Because of tea.' },
    { id: 'look', title: 'How it looks', group: 'Pages', mark: 'new', markdown: 'It is blue.' },
    { id: 'late', title: 'Later', group: 'Pages' },
  ] as const;

  it('draws one page as its text, with no list, no version line and no place for buttons it was not given', async () => {
    view = await mount(<WorkDocument pages={[pages[0]]} state={null} task="F1" version={null} />);
    const root = view.container;
    expect(root.textContent).toBe('Because of tea.');
    expect(root.querySelector('nav, .fy-work-state, .fy-work-doc__actions')).toBeNull();
  });

  it('lists several pages in their groups, says which page is shown and which is still read', async () => {
    const opened: string[] = [];
    const draw = (page?: string) => (
      <WorkDocument
        actions={<button type="button">Yes</button>}
        onPage={id => opened.push(id)}
        pages={pages}
        state="waits"
        stateText="waiting for your yes"
        task="F1"
        version={4}
        {...(page === undefined ? {} : { page })}
      />
    );
    view = await mount(draw());
    const root = view.container;
    expect(root.querySelector('.fy-work-state')?.textContent).toBe('version 4 of &F1: waiting for your yes');
    expect(root.querySelector('.fy-work-doc__actions')?.textContent).toBe('Yes');
    expect(root.querySelector('.fy-work-doc__group-name')?.textContent).toBe('Pages');
    expect(root.querySelector('.fy-work-doc__mark')?.textContent).toBe('new');
    expect(root.querySelector('.fy-work-doc__here')?.textContent).toBe('Why');
    const look = [...root.querySelectorAll<HTMLButtonElement>('.fy-work-doc__page')][1];
    await interact(() => look?.click());
    expect(opened).toEqual(['look']);
    await view.render(draw('look'));
    expect(root.querySelector('.fy-work-doc__text')?.textContent).toBe('It is blue.');
    expect(root.querySelector('[aria-current="page"]')?.textContent).toContain('How it looks');
    await view.render(draw('late'));
    expect(root.querySelector('.fy-work-doc__text')?.textContent).toBe('Reading Later…');
  });
});
