import { describe, expect, test } from 'bun:test';
import { inputRequestOf, itemOf, resolvedOf, responseOf, snapshotOf } from '../../../../daemon/lib/routes/project.ts';
import { coverOf, isWardenAsk, onBoard, projectedRow } from '../../../../daemon/lib/routes/visibility.ts';
import type { AskDb } from '../../../../daemon/lib/store/rows.ts';

const NOW = '2026-12-09T00:00:00.000Z';
const row = (over: Partial<AskDb> = {}): AskDb => ({
  id: 1,
  kind: 'yesno',
  state: 'open',
  title: 'Ship it?',
  why: 'Ready.',
  recommendation: null,
  how_to_resolve: null,
  context: null,
  options_json: null,
  fields_json: null,
  urgency: 0,
  waiting: 'owner',
  snoozed_until: null,
  about_kind: 'ferret',
  about_ref: 'f1',
  from_ferret: 'f1',
  raised_by: 'agent',
  raiser: 'agents',
  raise_key: null,
  raised_at: '2026-12-08T00:00:00.000Z',
  closed_at: null,
  close_reason: null,
  answer_json: null,
  answered_by: null,
  version: 1,
  summary: 's',
  wording: 'w',
  ...over,
});
const answer = (effect: Record<string, unknown>): string => JSON.stringify(effect);

describe('an open ask as an item', () => {
  test('who raised it, whether it waits on its ferret, and a snooze that has not run out', () => {
    expect(itemOf(row({ raised_by: 'human', from_ferret: null }), NOW)).toMatchObject({
      raisedBy: 'human',
      raisedBySession: null,
    });
    expect(itemOf(row({ raised_by: 'daemon', from_ferret: null }), NOW)).toMatchObject({ raisedBy: 'daemon' });
    expect(itemOf(row({ waiting: 'ferret' }), NOW)).toMatchObject({ waitingOn: 'ferret', waitingFor: 'info' });
    const parked = itemOf(row({ waiting: 'ferret', snoozed_until: '2999-01-01T00:00:00.000Z' }), NOW);
    expect(parked).toMatchObject({ parked: { reason: 'snoozed' } });
    expect(parked).not.toHaveProperty('waitingOn');
    expect(itemOf(row({ snoozed_until: '2000-01-01T00:00:00.000Z' }), NOW)).not.toHaveProperty('parked');
  });

  test('a standing daemon task carries the ref the app draws its cancel card from; another ask carries none', () => {
    const standing = itemOf(
      row({ kind: 'task', raised_by: 'daemon', from_ferret: null, raiser: 'board', raise_key: 'k1' }),
      NOW,
    );
    expect(standing.sourceRef).toBe('standing:board:k1');
    expect(itemOf(row({ raise_key: 'k2' }), NOW).sourceRef).toBeNull();
  });

  test('the Vault’s input card names its request only by its own raise key', () => {
    const key = `vault.input:${'b'.repeat(32)}:2`;
    expect(inputRequestOf(row({ kind: 'input', raiser: 'vault', raise_key: key }))).toBe('b'.repeat(32));
    expect(inputRequestOf(row({ kind: 'input', raiser: 'someone', raise_key: key }))).toBeUndefined();
    expect(inputRequestOf(row({ kind: 'input', raiser: 'vault', raise_key: null }))).toBeUndefined();
    expect(inputRequestOf(row({ kind: 'yesno', raiser: 'vault', raise_key: key }))).toBeUndefined();
  });
});

describe('what a stored answer reads as', () => {
  test('each effect reads as the response of the kind that took it, and as nothing for another kind', () => {
    expect(responseOf(row({ answer_json: null }))).toBeUndefined();
    expect(responseOf(row({ kind: 'permission', answer_json: answer({ effect: 'approve' }) }))).toEqual({
      kind: 'permission',
      decision: 'approve',
    });
    expect(responseOf(row({ kind: 'yesno', answer_json: answer({ effect: 'reject' }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'choice', answer_json: answer({ effect: 'choose', choice: 'x' }) }))).toEqual({
      kind: 'multiple-choice',
      choice: 'x',
    });
    expect(responseOf(row({ kind: 'task', answer_json: answer({ effect: 'choose', choice: 'x' }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'choice', answer_json: answer({ effect: 'choose' }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'review', answer_json: answer({ effect: 'good' }) }))).toEqual({
      kind: 'answer-review',
      verdict: 'good',
    });
    expect(responseOf(row({ kind: 'yesno', answer_json: answer({ effect: 'good' }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'review', answer_json: answer({ effect: 'clarify', text: 'more' }) }))).toMatchObject(
      { verdict: 'clarify', clarification: 'more' },
    );
    expect(responseOf(row({ kind: 'reply', answer_json: answer({ effect: 'clarify', text: 'eu' }) }))).toEqual({
      kind: 'open-question',
      answer: 'eu',
    });
    expect(responseOf(row({ kind: 'yesno', answer_json: answer({ effect: 'clarify', text: 'eu' }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'form', answer_json: answer({ effect: 'done', values: { a: 'b' } }) }))).toEqual({
      kind: 'form',
      answers: [{ id: 'a', picked: 'b' }],
    });
    expect(responseOf(row({ kind: 'form', answer_json: answer({ effect: 'done', values: {} }) }))).toBeUndefined();
    expect(responseOf(row({ kind: 'task', answer_json: answer({ effect: 'done' }) }))).toBeUndefined();
  });
});

describe('a closed ask as a resolved item, and who ended it', () => {
  test('the owner’s answer is a human’s, a lead’s answer its ferret’s, a withdrawal its raiser’s, a dismissal the owner’s', () => {
    const answered = {
      state: 'answered' as const,
      closed_at: NOW,
      answer_json: answer({ effect: 'approve' }),
      kind: 'permission' as const,
    };
    expect(resolvedOf(row({ ...answered, answered_by: 'host' }))).toMatchObject({
      disposition: 'done',
      resolvedBy: 'human',
      response: { decision: 'approve' },
    });
    expect(resolvedOf(row({ ...answered, answered_by: 'device:phone' }))).toMatchObject({ resolvedBy: 'human' });
    expect(resolvedOf(row({ ...answered, answered_by: 'f-lead' }))).toMatchObject({
      resolvedBy: 'agent',
      resolvedBySession: 'f-lead',
    });
    // M2: who dismissed it is read from the ask's act (`dismissers`), never assumed to be the owner.
    const dismissed = row({ state: 'dismissed', closed_at: NOW, close_reason: 'dismissed' });
    expect(resolvedOf(dismissed, new Map([[1, 'host']]))).toMatchObject({
      disposition: 'dismissed',
      resolvedBy: 'human',
    });
    expect(resolvedOf(dismissed, new Map([[1, 'device:phone']]))).toMatchObject({ resolvedBy: 'human' });
    expect(resolvedOf(dismissed, new Map([[1, 'f-lead']]))).toMatchObject({
      disposition: 'dismissed',
      resolvedBy: 'agent',
      resolvedBySession: 'f-lead',
    });
    // A dismissal with no act (the raiser's own close) is its raiser's, never the owner's.
    expect(resolvedOf(dismissed)).toMatchObject({ resolvedBy: 'agent', resolvedBySession: 'f1' });
    expect(resolvedOf({ ...dismissed, raised_by: 'daemon', from_ferret: null })).toMatchObject({
      resolvedBy: 'daemon',
    });
    expect(resolvedOf(row({ state: 'dismissed', closed_at: NOW, close_reason: 'withdrawn' }))).toMatchObject({
      resolvedBy: 'agent',
      resolvedBySession: 'f1',
    });
    expect(
      resolvedOf(
        row({ state: 'dismissed', closed_at: NOW, close_reason: 'withdrawn', raised_by: 'daemon', from_ferret: null }),
      ),
    ).toMatchObject({ resolvedBy: 'daemon' });
    expect(resolvedOf(row({ state: 'dismissed', closed_at: null }))).toMatchObject({
      resolvedAt: '2026-12-08T00:00:00.000Z',
    });
  });

  test('a board is its open asks, then what was closed, with a count', () => {
    const board = snapshotOf(
      'f1',
      [row()],
      [row({ id: 2, state: 'dismissed', close_reason: 'dismissed', closed_at: NOW })],
      NOW,
      NOW,
    );
    expect([board.sessionId, board.count, board.items.length, board.resolved.length, board.updatedAt]).toEqual([
      'f1',
      1,
      1,
      1,
      NOW,
    ]);
  });
});

describe('who reads what of a Warden ask', () => {
  const wardenRow = row({
    raiser: 'warden',
    raised_by: 'daemon',
    from_ferret: null,
    about_ref: 'f1',
    context: 'secret',
    why: 'secret',
    kind: 'task',
  });
  const reach = (started: boolean, may: boolean) => ({
    startedByWarden: async () => started,
    mayTouch: async () => may,
  });
  const failing = {
    startedByWarden: async () => Promise.reject(new Error('down')),
    mayTouch: async () => Promise.reject(new Error('down')),
  };

  test('an ask is the Warden’s by its raiser or by who started the ferret that raised it; with no answer from Ferrets it is', async () => {
    expect(await isWardenAsk(undefined, wardenRow)).toBe(true);
    expect(await isWardenAsk(undefined, row({ raised_by: 'human', from_ferret: null }))).toBe(false);
    expect(await isWardenAsk(undefined, row())).toBe(true);
    expect(await isWardenAsk(reach(false, true), row())).toBe(false);
    expect(await isWardenAsk(reach(true, true), row())).toBe(true);
    expect(await isWardenAsk(failing, row())).toBe(true);
  });

  test('the owner reads whole; a ferret in the lineage reads it projected; any other, or one with no reach, reads nothing', async () => {
    expect(await coverOf(reach(false, false), undefined, 'f1', wardenRow)).toBe('plain');
    expect(await coverOf(reach(false, false), 'f1', 'f1', row())).toBe('plain');
    expect(await coverOf(reach(false, true), 'f9', 'f1', wardenRow)).toBe('project');
    expect(await coverOf(reach(false, false), 'f9', 'f1', wardenRow)).toBe('omit');
    expect(await coverOf(undefined, 'f9', 'f1', wardenRow)).toBe('omit');
    expect(await coverOf(failing, 'f9', 'f1', wardenRow)).toBe('omit');
    // A notice that names no ferret is about the board it stands on.
    expect(
      await coverOf(reach(false, true), 'f9', 'f1', { ...wardenRow, about_kind: 'machine', about_ref: null }),
    ).toBe('project');
  });

  test('a projected row keeps no word of the investigator’s', () => {
    const shown = projectedRow(wardenRow);
    expect(JSON.stringify(shown)).not.toContain('secret');
    expect(shown.kind).toBe('notice');
  });

  test('an ask is on a board when its ferret raised it or it is about that ferret', () => {
    expect(onBoard(row(), 'f1')).toBe(true);
    expect(onBoard(row({ from_ferret: null }), 'f1')).toBe(true);
    expect(onBoard(row({ from_ferret: 'f2', about_ref: 'f2' }), 'f1')).toBe(false);
  });
});

describe('a dismissal with no act, by a human raiser', () => {
  test('is its raiser’s: a human’s', () => {
    expect(
      resolvedOf(
        row({ state: 'dismissed', closed_at: NOW, close_reason: 'dismissed', raised_by: 'human', from_ferret: null }),
      ),
    ).toMatchObject({ resolvedBy: 'human' });
  });
});
