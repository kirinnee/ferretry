import { describe, expect, test } from 'bun:test';
import type { Task } from '../../../contract/index.ts';
import {
  agreesToBuild,
  type HisPress,
  hisPressFor,
  pressNote,
  pressReason,
  saysBuild,
  takesHisPress,
} from '../../../daemon/lib/work/his-press.ts';
import { workTask } from '../../support/work.ts';
import { clarity, triage } from './fixtures.ts';

const at = (minute: number): string => `2026-12-25T02:${String(minute).padStart(2, '0')}:00.000Z`;
/** The task of the first of the ten wishes: made at :16, on no topic, held by its lead. */
const task = (over: Partial<Task> = {}, work: Partial<Task['work']> = {}): Task =>
  workTask({ stage: 'spec', triage: triage(), ...work }, {
    id: 'F1',
    owner: 'f1',
    createdAt: at(16),
    history: [],
    ...over,
  } as never);
const other = (over: Partial<Task> = {}, work: Partial<Task['work']> = {}): Task =>
  task({ id: 'F2' as never, ...over }, work);
const press = (over: Partial<HisPress> = {}): HisPress => ({
  item: 'A2',
  topic: 'A1',
  names: [],
  raisedAt: at(17),
  words: 'Build it',
  at: at(18),
  shown: 'An option for underscores, dash stays the default. Also a flag on the command. Tests and docs updated.',
  option: 'An option for underscores, dash stays the default.',
  unchanged: false,
  ...over,
});
const found = (presses: readonly HisPress[], cards: readonly Task[] = [], its = task()) =>
  hisPressFor(its, presses, [its, ...cards], 'f1')?.item;

describe('which words say "build it"', () => {
  test.each(['Build it', 'build it.', 'Yes, build it', 'Please build it', 'Build this'])('%s', label => {
    expect(saysBuild(label)).toBe(true);
    expect(agreesToBuild(label)).toBe(true);
  });

  test.each([
    'Go ahead',
    'Do it',
    'Yes',
    'No',
    'Got it',
    'Build it later',
    'Do not build it',
    "Don't build it",
    'Build it?? no',
    'Build',
    'Approve',
  ])('not the label %s', label => expect(saysBuild(label)).toBe(false));

  test('typed on an item that offers it, "go ahead" says the same; a bare yes, or a word more, does not', () => {
    for (const words of ['go ahead', 'Yes, do it']) expect(agreesToBuild(words)).toBe(true);
    for (const words of ['yes', 'go ahead, but with dots', 'do not build it', 'no', ''])
      expect(agreesToBuild(words)).toBe(false);
  });
});

describe('which plan may take his press', () => {
  const wish = [{ code: 'owner-idea' }];
  test('the first plan of a small, safe task that is asked about only because the wish was his', () => {
    expect(takesHisPress(task(), 1, wish)).toBe(true);
    expect(takesHisPress(task(), 1, [{ code: 'topic-asks' }])).toBe(true);
    expect(takesHisPress(task({}, { triage: triage({ size: 'tiny' }) }), 1, wish)).toBe(true);
  });

  test('a new version, a new decision and a step with no way back ask him', () => {
    expect(takesHisPress(task(), 2, wish)).toBe(false);
    for (const code of ['new-decision', 'crossed-bound', 'step-without-undo', 'hard-to-undo-risk', 'mix-idea'])
      expect(takesHisPress(task(), 1, [...wish, { code }])).toBe(false);
    expect(takesHisPress(task(), 1, [])).toBe(false);
  });

  test.each([
    ['medium', triage({ size: 'medium' })],
    ['a risk', triage({ risk: { level: 'medium', tags: [] } })],
    ['a tag on a low risk', triage({ risk: { level: 'low', tags: ['security'] } })],
    ['an emergency', triage({ emergency: true })],
    ['an open question that blocks', triage({ clarity: clarity({ noBlockingUnknowns: false }) })],
    ['no clear goal', triage({ clarity: clarity({}, true) })],
    ['no triage', undefined],
  ])('not with %s', (_what, record) => {
    expect(takesHisPress(task({}, { triage: record }), 1, wish)).toBe(false);
  });

  test('not a part of another task, and not a find-out', () => {
    expect(takesHisPress(task({ parent: { id: 'F9' } as never }), 1, wish)).toBe(false);
    expect(takesHisPress(task({}, { kind: 'find-out' }), 1, wish)).toBe(false);
  });
});

describe('which press it is', () => {
  test('the first wish: an item that names no task, on a topic nobody else uses, for the only task of the ferret', () => {
    expect(found([press()])).toBe('A2');
  });

  test('another task it could be about rules it out: one still going, one that ended after the item was raised, one made since', () => {
    expect(found([press()], [other()])).toBeUndefined();
    const ended = (minute: number) =>
      other({ dropped: { at: at(minute) } as never, history: [{ seq: 1, at: at(minute), type: 'dropped' }] as never });
    expect(found([press()], [ended(18)])).toBeUndefined();
    expect(found([press()], [other({ createdAt: at(19) })])).toBeUndefined();
    // Over before the item was raised, another ferret's, or no work to build: it cannot be meant.
    expect(found([press()], [ended(16)])).toBe('A2');
    expect(found([press()], [other({ owner: 'f7', assignee: 'f7' })])).toBe('A2');
    expect(found([press()], [other({}, { kind: 'find-out' })])).toBe('A2');
    // A helper holds it, and the ferret still leads it.
    expect(found([press()], [other({ assignee: 'h1' })])).toBeUndefined();
  });

  test('the topic: the task’s own, or one no other task lies on; the standing approvals topic is nobody’s own', () => {
    const on = (id: string, ferret = 'lead') => task({}, { topic: { ferret, id } });
    expect(found([press()], [], on('A1'))).toBe('A2');
    expect(found([press()], [], on('A8'))).toBeUndefined();
    expect(found([press()], [], on('A8', 'board'))).toBe('A2');
    const theirs = other({ owner: 'f7', assignee: 'f7' }, { topic: { ferret: 'lead', id: 'A1' } });
    expect(found([press()], [theirs])).toBeUndefined();
  });

  test('an item that names this task counts beside another task, but only while it stands as he answered it', () => {
    const named = press({ names: ['F1'], unchanged: true });
    expect(found([named], [other()])).toBe('A2');
    expect(found([{ ...named, unchanged: false }], [other()])).toBeUndefined();
    expect(found([press({ names: ['F2'], unchanged: true })])).toBeUndefined();
    expect(found([press({ names: ['F1', 'F2'], unchanged: true })])).toBeUndefined();
  });

  test('two presses that could be meant, an item from before the task, and none at all: he is asked', () => {
    expect(found([press(), press({ item: 'A3' })])).toBeUndefined();
    expect(found([press({ raisedAt: at(15) })])).toBeUndefined();
    expect(found([])).toBeUndefined();
  });

  test('an item that showed him nothing is no yes to anything', () => {
    for (const shown of ['', 'Shall I?', 'I add the option for underscores.', 'Yes. No. Done.'])
      expect(found([press({ shown })])).toBeUndefined();
  });

  test('one item serves one plan: the line it left on another task rules it out, whoever holds that task now', () => {
    const line = [{ seq: 1, at: at(16), type: 'note', text: pressNote(press()) }] as never;
    const used = other({ owner: 'f7', assignee: 'f7', history: line });
    expect(found([press({ names: ['F1'], unchanged: true })], [used])).toBeUndefined();
    expect(found([press({ item: 'A22' })], [used])).toBe('A22');
  });
});

test('the history says whose yes it was and where, and the ferret reads how to show him the plan', () => {
  expect(pressNote(press())).toBe(
    'the owner\'s yes to this plan: "Build it" on ^A2, so he is not asked a second time. What he pressed: An option for underscores, dash stays the default.',
  );
  const reason = pressReason({ id: 'F1' as never }, press());
  expect(reason.code).toBe('his-press');
  expect(reason.text).toContain('`fy agenda show A2 --yaml > /tmp/item-A2.yaml`');
  expect(reason.text).toContain('from-work: spec, task: F1');
  expect(reason.text).toContain('`fy agenda put A2 --file /tmp/item-A2.yaml`');
});
