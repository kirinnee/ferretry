/** Which ferret ended for good, read from its record: only then may another lead speak for its tasks. */
import { expect, test } from 'bun:test';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { endedForGood } from '../../../daemon/adapters/ended-for-good.ts';

const NOW = Date.parse('2026-10-30T10:00:00.000Z');
const HOUR_AGO = '2026-10-30T09:00:00.000Z';
const by = (kind: 'owner' | 'ferret' | 'daemon', act = 'stop') => ({
  kind: 'read' as const,
  causes: [{ at: HOUR_AGO, act, actor: kind === 'ferret' ? { kind, id: 'f9' } : { kind }, reason: 'x' }],
});
const NOBODY = { kind: 'read' as const, causes: [] };

test.each([
  ['runs', { state: 'idle' }, NOBODY, false],
  ['said it is done', { cause: { kind: 'completed' } }, NOBODY, true],
  ['said so a moment ago', { cause: { kind: 'completed' }, stateAt: '2026-10-30T09:59:59.000Z' }, NOBODY, true],
  ['the owner stopped it', { cause: { kind: 'stopped' } }, by('owner'), true],
  ['a ferret stopped it', { cause: { kind: 'stopped' } }, by('ferret'), true],
  [
    'stopped a moment ago: a restart may be under way',
    { cause: { kind: 'stopped' }, stateAt: '2026-10-30T09:55:00.000Z' },
    by('owner'),
    false,
  ],
  ['a person closed its terminal', { cause: { kind: 'clean_exit' } }, NOBODY, true],
  ['it crashed', { cause: { kind: 'tmux_crashed' } }, NOBODY, false],
  ['its sign-in ended', { cause: { kind: 'login_ended' } }, NOBODY, false],
  ['stopped, and nobody can read by whom', { cause: { kind: 'stopped' } }, { kind: 'unavailable' }, false],
  ['stopped, and the record says nothing of it', { cause: { kind: 'stopped' } }, NOBODY, false],
] as const)('%s', async (_name, record, causes, ended) => {
  const ferrets = new FakeFerrets();
  ferrets.add({ id: ferretId('f2'), state: 'stopped', stateAt: HOUR_AGO, ...record } as never);
  ferrets.setCauses(ferretId('f2'), causes as never);
  expect(await endedForGood(ferrets, 'f2', NOW)).toBe(ended);
});

test('one without a record, or that cannot be looked up, is taken for a living one', async () => {
  const ferrets = new FakeFerrets();
  expect(await endedForGood(ferrets, 'f2', NOW)).toBe(false);
  const broken = { ...ferrets, list: async () => await Promise.reject(new Error('busy')) } as never;
  expect(await endedForGood(broken, 'f2', NOW)).toBe(false);
});
