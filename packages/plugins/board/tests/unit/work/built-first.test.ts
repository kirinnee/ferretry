import { describe, expect, test } from 'bun:test';
import type { Task, WorkBlock } from '../../../contract/index.ts';
import type { TranscriptEvent } from '../../../daemon/lib/board/transcript-events.ts';
import { lastTurn } from '../../../daemon/lib/board/turn-check.ts';
import {
  builtFirstMessage,
  builtFirstOf,
  MAX_TOLD,
  namedByCommands,
  openedByUs,
  toldNote,
  toldOf,
  turnWrites,
} from '../../../daemon/lib/work/built-first.ts';
import { builtFirstEntry, parseBuiltFirstEntry } from '../../../daemon/lib/work/built-first-service.ts';
import { APPROVED_SPEC, workTask } from '../../support/work.ts';
import { triage } from './fixtures.ts';

const FOLDER = '/work/badge';
const person = (text: string): TranscriptEvent => ({
  kind: 'message',
  role: 'user',
  text,
  timestamp: '2026-12-24T10:00:00.000Z',
});
const call = (name: string, input: unknown, id = 'c0'): TranscriptEvent =>
  ({ kind: 'tool-call', role: 'assistant', call: { id, name, input } }) as TranscriptEvent;
const result = (callId: string, isError: boolean): TranscriptEvent =>
  ({ kind: 'tool-result', role: 'tool', result: { callId, content: '', isError } }) as TranscriptEvent;
const writes = (...events: readonly TranscriptEvent[]) => turnWrites(lastTurn([person('go'), ...events]), FOLDER);

const FACTS = { roundStart: 'fy round start F7 --folder /work/badge --builder one --reviewer two' };

describe('which task is a case', () => {
  test.each<[string, Partial<WorkBlock>, 'before' | 'work' | undefined]>([
    ['nobody triaged it', { stage: 'triage' }, 'before'],
    ['triaged, still in New', { stage: 'triage', triage: triage() }, 'before'],
    ['in discovery', { stage: 'discovery', triage: triage() }, 'before'],
    ['its plan is not written', { stage: 'spec', triage: triage() }, 'before'],
    ['at work after his yes', { stage: 'work', triage: triage(), spec: APPROVED_SPEC }, 'work'],
    ['a tiny one at work', { stage: 'work', triage: triage({ size: 'tiny', quick: true }) }, undefined],
    ['a question', { kind: 'find-out', stage: 'triage' }, undefined],
    ['built', { stage: 'built', triage: triage(), spec: APPROVED_SPEC }, undefined],
    ['parked', { stage: 'parked', triage: triage() }, undefined],
  ])('%s', (_name, work, expected) => {
    expect(builtFirstOf(workTask(work))).toBe(expected);
  });

  test('a plan that was sent and waits for its yes is no case: the owner has it', () => {
    const { approved: _yes, ...waiting } = APPROVED_SPEC;
    expect(builtFirstOf(workTask({ stage: 'spec', triage: triage(), spec: waiting }))).toBeUndefined();
  });

  test('a dropped task is none', () => {
    const dropped = { ...workTask({ stage: 'triage' }), dropped: { at: 'x', reason: 'no', by: { kind: 'owner' } } };
    expect(builtFirstOf(dropped as unknown as Task)).toBeUndefined();
  });
});

describe('what a turn wrote in the project', () => {
  test('the files of the edit tools and of a patch, by their path in the folder, each once', () => {
    const wrote = writes(
      call('Edit', { file_path: '/work/badge/src/a.ts' }),
      call('Edit', { file_path: 'src/a.ts' }),
      call('NotebookEdit', { notebook_path: '/work/badge/n.ipynb' }),
      call('apply_patch', { input: '*** Begin Patch\n*** Update File: src/b.ts\n@@\n*** Add File: src/c.ts\n+x' }),
      call('apply_patch', '*** Begin Patch\n*** Delete File: src/d.ts\n'),
    );
    expect(wrote.files).toEqual(['src/a.ts', 'n.ipynb', 'src/b.ts', 'src/c.ts', 'src/d.ts']);
  });

  test('a patch run through the shell names its files too', () => {
    const wrote = writes(call('exec_command', { cmd: "apply_patch <<'P'\n*** Update File: src/b.ts\nP" }));
    expect(wrote.files).toEqual(['src/b.ts']);
  });

  test('nothing outside the folder, nothing under /tmp, not a sibling whose name begins the same', () => {
    const wrote = writes(
      call('Write', { file_path: '/tmp/plan.md' }),
      call('Write', { file_path: '/work/badge-two/a.ts' }),
      call('Write', { file_path: '../other/a.ts' }),
      call('Write', { file_path: '/work/badge' }),
      call('Write', { content: 'no path' }),
    );
    expect(wrote.files).toEqual([]);
  });

  test('the plan’s own file is no change of the project, wherever it lies', () => {
    const wrote = writes(
      call('Bash', { command: 'fy task spec --template make > plan.md' }),
      call('Write', { file_path: '/work/badge/plan.md' }),
      call('Write', { file_path: '/work/badge/docs/my plan.md' }),
      call('Bash', { command: 'fy task spec F7 --file "docs/my plan.md"' }),
    );
    expect(wrote).toEqual({ files: [], commands: [] });
  });

  test('an edit that failed wrote nothing', () => {
    const wrote = writes(
      call('Edit', { file_path: 'src/a.ts' }, 'bad'),
      result('bad', true),
      call('Edit', { file_path: 'src/b.ts' }, 'good'),
      result('good', false),
    );
    expect(wrote.files).toEqual(['src/b.ts']);
  });

  test.each([
    ['cat > src/a.ts <<E\nx\nE', true],
    ['sed -i s/a/b/ src/a.ts', true],
    ['perl -pi -e s/a/b/ src/a.ts', true],
    ['echo x | tee src/a.ts', true],
    ['git mv src/a.ts src/b.ts', true],
    ['cat src/a.ts 2>/dev/null', false],
    ['bun test 2>&1 | tail -5', false],
    ['git status && rg badge src', false],
  ])('a shell command that writes: %s', (command, expected) => {
    expect(writes(call('Bash', { command })).commands).toEqual(expected ? [command] : []);
  });

  test('of what git saw, only what a command of the turn names is its own', () => {
    expect(namedByCommands(['src/a.ts', 'src/his.ts'], ['sed -i s/a/b/ src/a.ts'])).toEqual(['src/a.ts']);
    expect(namedByCommands(['src/a.ts'], [])).toEqual([]);
  });
});

describe('the words', () => {
  test('a task nobody triaged: every step with its command, one a line', () => {
    const task = workTask({ stage: 'triage' });
    const text = builtFirstMessage('before', task, FACTS);
    const ref = `&${task.id}`;
    const [steps = '', go = ''] = text.split('\nOnly if ');
    expect(go).toContain(`fy task stage ${task.id} work --reason 'the owner said: "<his exact words>"'`);
    expect(steps).toBe(
      [
        `You changed files, but ${ref} has no plan the owner said yes to, and nobody has reviewed it. Do not build on. Keep what you wrote.`,
        `1. \`fy task triage ${task.id} --kind make --size small --risk low --loop yes|no --loop-why "<one line>" --title "<2 to 5 words that name the wish>"\` (say the true size and risk: tiny, small, medium or large; low, medium or high; the sign-in, money, deleting and going live are never tiny or low; and whether a mistake here hurts: loop yes, else no). When the answer says it is at work (tiny), skip ALL steps below: finish it, check it yourself, then say the result in plain words in your last message: the owner is shown it on the task.`,
        `2. \`fy task stage ${task.id} spec --reason "the plan comes before the code"\``,
        `3. \`fy task spec --template make > /tmp/plan-${task.id}.md\`, then fill that file in: what you built already, and what is still missing.`,
        `4. \`fy task spec ${task.id} --file /tmp/plan-${task.id}.md\` (the owner is asked by itself; ask nothing about it yourself).`,
        `5. Wait for the owner's yes. Then start its rounds: \`${FACTS.roundStart}\` (or another reviewer from \`fy recommend\`).`,
      ].join('\n'),
    );
  });

  test('a tiny job reads how it ends in its first step, before any order about a plan or rounds', () => {
    const lines = builtFirstMessage('before', workTask({ stage: 'triage' }), FACTS).split('\n');
    const first = lines.findIndex(line => line.includes('skip ALL steps below'));
    expect(first).toBe(1);
    expect(lines[first]).toContain('say the result in plain words in your last message');
    expect(lines[first]).not.toContain('fy round start');
    expect(lines.findIndex(line => line.includes('fy round start'))).toBeGreaterThan(first);
  });

  test('a triaged one starts at the stage, one already in spec at the plan', () => {
    const triaged = builtFirstMessage('before', workTask({ stage: 'triage', triage: triage() }), FACTS);
    expect(triaged).toContain('\n1. `fy task stage');
    const planning = builtFirstMessage('before', workTask({ stage: 'spec', triage: triage() }), FACTS);
    expect(planning).toContain('\n1. `fy task spec --template make');
    expect(planning).not.toContain(' spec --reason');
  });

  test('where no review can run the last step is to finish it, and why', () => {
    const one = builtFirstMessage('before', workTask({ stage: 'spec' }), { ...FACTS, noRounds: 'one-runtime' });
    expect(one).toContain('No review can run here (');
    expect(one).not.toContain('fy round start');
    const off = builtFirstMessage('work', workTask(), { ...FACTS, noRounds: 'off' });
    expect(off).toContain('rounds are switched off');
    expect(off).toContain('ask nothing about it yourself.');
  });

  test('while Loops is off a lead sent back for a plan reads no word of a loop, a round or a review', () => {
    const off = builtFirstMessage('before', workTask({ stage: 'triage' }), { ...FACTS, noRounds: 'off' });
    expect(off).not.toMatch(/loop|round|review|nobody else/iu);
    expect(off).toContain('has no plan the owner said yes to. Do not build on.');
    expect(off).toContain('--risk low --title ');
    expect(off).toMatch(/Then build it, run its checks, and run `fy task stage F\d+ built --reason "…"`\.$/mu);
  });

  test('a tiny, clear task where no review can run goes straight on, and says where the owner learns that no loop ran', () => {
    const tiny = builtFirstMessage('work', workTask({ triage: triage({ size: 'tiny' }) }), {
      ...FACTS,
      noRounds: 'no-git',
    });
    expect(tiny).toContain('it goes straight on, with no review and no question for the owner');
    expect(tiny).toContain('You asked for a loop. None could run: <why>.');
    expect(tiny).not.toContain('ask nothing about it yourself.');
  });

  test('no command holds a bare "&F7": in a shell that ends the command before it', () => {
    for (const task of [workTask({ stage: 'triage' }), workTask()])
      for (const kind of ['before', 'work'] as const)
        for (const facts of [FACTS, { ...FACTS, noRounds: 'off' as const }])
          for (const [, command] of builtFirstMessage(kind, task, facts).matchAll(/`([^`]+)`/gu))
            expect(command).not.toContain('&');
  });

  test('at work: the filled-in start of the rounds', () => {
    expect(builtFirstMessage('work', workTask(), FACTS)).toContain(`1. \`${FACTS.roundStart}\``);
  });

  test('a later turn knows our message, and only for its own task', () => {
    const task = workTask({ stage: 'triage' });
    const turn = lastTurn([person(builtFirstMessage('before', task, FACTS))]);
    expect(openedByUs(turn, task, 'before')).toBe(true);
    expect(openedByUs(turn, task, 'work')).toBe(false);
    expect(openedByUs(turn, { id: 'F999' as Task['id'] }, 'before')).toBe(false);
    expect(openedByUs(lastTurn([person('fix it')]), task, 'before')).toBe(false);
    const pasted = `<pasted_content id="p1">\n${builtFirstMessage('work', task, FACTS)}\n</pasted_content id="p1">`;
    expect(openedByUs({ opener: pasted }, task, 'work')).toBe(true);
  });
});

describe('the count', () => {
  const line = (text: string, actor: unknown, at = '2026-12-24T10:00:00.000Z') => ({ type: 'note', text, actor, at });
  test('only the daemon’s own lines about this case', () => {
    const history = [
      line(toldNote('before', 1), { kind: 'daemon' }),
      line(toldNote('before', 2), { kind: 'ferret', ferret: 'f1', name: 'f1' }),
      line(toldNote('work', 1), { kind: 'daemon' }),
      line('something else', { kind: 'daemon' }),
      line(toldNote('before', 2), { kind: 'daemon' }, '2026-12-24T11:00:00.000Z'),
    ] as unknown as Task['history'];
    expect(toldOf({ history }, 'before')).toEqual({ times: MAX_TOLD, at: '2026-12-24T11:00:00.000Z' });
    expect(toldOf({ history: [] }, 'before')).toEqual({ times: 0 });
  });

  test('an entry names its task and its case, and nothing else is one', () => {
    const id = 'F7' as Task['id'];
    expect(parseBuiltFirstEntry(builtFirstEntry(id, 'work'))).toEqual({ id, kind: 'work' });
    expect(parseBuiltFirstEntry('no-review:F7:v1:one-runtime:aaaa')).toBeUndefined();
    expect(parseBuiltFirstEntry('built-first:F7:done')).toBeUndefined();
  });
});
