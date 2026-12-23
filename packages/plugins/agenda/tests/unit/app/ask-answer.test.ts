import { describe, expect, it } from 'bun:test';
import { routeOf, askAnswers, boardOf, isMachineAsk, notNeededBody, snoozeBody } from '../../../app/lib/ask-answer.ts';
import { full, row } from '../../support/app/ask-world.ts';

const labels = (source: Parameters<typeof askAnswers>[0]) => askAnswers(source).map(answer => answer.label);

describe('what an ask offers', () => {
  it('offers the answers of each kind', () => {
    expect(labels(full(1))).toEqual(['Done', 'Need more info']);
    expect(labels(full(1, { type: 'yesno' }))).toEqual(['Yes', 'No']);
    expect(labels(full(1, { type: 'permission' }))).toEqual(['Approve', 'Reject']);
    expect(labels(full(1, { type: 'review' }))).toEqual(['Good', 'Not good']);
    expect(labels(full(1, { type: 'notice' }))).toEqual(['Got it']);
    for (const type of ['reply', 'form'] as const) expect(labels(full(1, { type, why: 'x' }))).toEqual(['Send']);
    expect(labels(full(1, { type: 'choice', options: [{ label: 'Blue' }, { label: 'Red' }] }))).toEqual([
      'Blue',
      'Red',
    ]);
    // A secret prompt is never answered in words: no text answer at all, so a missing Vault renderer fails closed.
    expect(labels(full(1, { type: 'input', why: 'x' }))).toEqual([]);
    expect(labels(full(1, { type: 'choice' }))).toEqual([]);
    expect(askAnswers(full(1, { type: 'choice', options: [{ label: 'Blue' }] }))[0]?.primary).toBe(true);
  });

  it('sends each answer as the one body the daemon takes, with the ask’s version', () => {
    const one = (over: Parameters<typeof full>[1], key: string, text = '') =>
      askAnswers(full(7, { version: 3, ...over }))
        .find(answer => answer.key === key)
        ?.body(text);
    expect(one({}, 'done', ' fine ')).toEqual({ action: 'resolve', id: 'A7', note: 'fine', askVersion: 3 });
    expect(one({}, 'done')).toEqual({ action: 'resolve', id: 'A7', askVersion: 3 });
    expect(one({}, 'needs-info', 'more?')).toEqual({ action: 'needs-info', id: 'A7', note: 'more?' });
    expect(one({}, 'needs-info')).toEqual({ action: 'needs-info', id: 'A7' });
    expect(one({ type: 'yesno' }, 'no')).toEqual({
      action: 'resolve',
      id: 'A7',
      response: { kind: 'multiple-choice', choice: 'No' },
      askVersion: 3,
    });
    expect(one({ type: 'permission' }, 'approve')).toEqual({
      action: 'resolve',
      id: 'A7',
      response: { kind: 'permission', decision: 'approve' },
      askVersion: 3,
    });
    expect(one({ type: 'review' }, 'good')).toEqual({
      action: 'resolve',
      id: 'A7',
      response: { kind: 'answer-review', verdict: 'good' },
      askVersion: 3,
    });
    expect(one({ type: 'review' }, 'not-good', ' no ')).toEqual({
      action: 'resolve',
      id: 'A7',
      response: { kind: 'answer-review', verdict: 'clarify', clarification: 'no' },
      askVersion: 3,
    });
    expect(one({ type: 'reply' }, 'reply', ' ok ')).toEqual({
      action: 'resolve',
      id: 'A7',
      response: { kind: 'open-question', answer: 'ok' },
      askVersion: 3,
    });
    expect(askAnswers(full(7, { type: 'review' })).find(answer => answer.key === 'not-good')?.needsText).toBe(true);
    expect(askAnswers(full(7, { type: 'reply' }))[0]?.needsText).toBe(true);
  });

  it('sends no version when the ask was not read whole', () => {
    expect(askAnswers(row(7))[0]?.body('')).toEqual({ action: 'resolve', id: 'A7' });
    expect(notNeededBody(row(7))).toEqual({ action: 'dismiss', id: 'A7' });
  });

  it('closes as not needed, and snoozes', () => {
    expect(notNeededBody(full(7, { version: 2 }), ' no ')).toEqual({
      action: 'dismiss',
      id: 'A7',
      note: 'no',
      askVersion: 2,
    });
    expect(snoozeBody(row(7), '2026-12-10T00:00:00.000Z')).toEqual({
      action: 'snooze',
      id: 'A7',
      until: '2026-12-10T00:00:00.000Z',
    });
    expect(snoozeBody(row(7), null)).toEqual({ action: 'unsnooze', id: 'A7' });
  });

  it('answers the machine’s own ask through its own few verbs, with no response and no version', () => {
    const machine = full(4, { from: undefined, about: { kind: 'machine' }, version: 9 });
    expect(isMachineAsk(machine)).toBe(true);
    expect(labels(machine)).toEqual(['Done']);
    expect(labels({ ...machine, type: 'notice' })).toEqual(['Got it']);
    expect(askAnswers(machine)[0]?.body(' k ')).toEqual({ action: 'resolve', id: 'A4', note: 'k' });
    expect(notNeededBody(machine)).toEqual({ action: 'dismiss', id: 'A4' });
    expect(boardOf(machine)).toBe('machine-agenda');
  });

  it('offers no generic answer for an agenda or a topic, even one the machine raised: its own round is the answer', () => {
    const raised = { from: undefined, about: { kind: 'machine' as const } };
    expect(labels(full(5, { type: 'agenda', ...raised }))).toEqual([]);
    expect(labels(full(5, { type: 'topic', ...raised }))).toEqual([]);
    expect(labels(full(5, { type: 'agenda', from: 'f1' }))).toEqual([]);
  });

  it('names the board an answer goes to: the ferret that raised it, else the ferret it is about, else the machine', () => {
    expect(boardOf(row(1, { from: 'f1' }))).toBe('f1');
    expect(boardOf(row(1, { from: undefined, about: { kind: 'ferret', ref: 'f2' } }))).toBe('f2');
    expect(boardOf(row(1, { from: undefined, about: { kind: 'task', ref: 'F1' } }))).toBe('machine-agenda');
    expect(isMachineAsk(row(1, { from: undefined, about: { kind: 'ferret', ref: 'f2' } }))).toBe(false);
  });
});

describe('routeOf', () => {
  it("sends an unsnooze of a ferret's agenda over the machine route, everything else where its ask came from", () => {
    const agenda = { from: 'f1', about: { kind: 'ferret', ref: 'f1' }, type: 'agenda' } as never;
    expect(routeOf(agenda, { action: 'unsnooze', id: 'A1' })).toBe('machine-agenda');
    expect(routeOf(agenda, { action: 'snooze', id: 'A1', until: '2099-01-01T09:00:00.000Z' })).toBe('f1');
    const plain = { from: 'f1', about: { kind: 'ferret', ref: 'f1' }, type: 'choice' } as never;
    expect(routeOf(plain, { action: 'unsnooze', id: 'A2' })).toBe('f1');
  });
});
