import { expect, test } from 'bun:test';
import type { TaskId } from '../../../contract/index.ts';
import { ScheduledFerrets } from '../../../daemon/adapters/scheduled-ferrets.ts';

const calls = {
  start: [] as unknown[][],
  resume: [] as unknown[][],
  stop: [] as unknown[][],
};
const api = (over: Record<string, unknown> = {}) =>
  new ScheduledFerrets({
    start: async (...args: unknown[]) => (calls.start.push(args), { ok: true, value: 'f-1' }),
    resume: async (...args: unknown[]) => (calls.resume.push(args), { ok: true, value: 'f-2' }),
    stop: async (...args: unknown[]) => void calls.stop.push(args),
    ...over,
  } as never);
const LEAD = 'lead-1';
const JOB = { folder: '/work/p', title: 'Do it', prompt: 'brief', task: 'F1' as TaskId, lead: LEAD, key: 'work:F1:0' };

test('a helper is started by the board under its lead, for its lead, under the task’s start key', async () => {
  const result = await api().startHelper(JOB);
  expect(result).toEqual({ ok: true, value: 'f-1' });
  expect(calls.start[0]).toEqual([
    {
      folder: '/work/p',
      parent: LEAD,
      role: 'helper',
      by: 'board',
      prompt: 'brief',
      options: { title: 'Do it', mode: 'auto', card: 'F1' },
    },
    { kind: 'agent', ferret: LEAD },
    { requestId: 'work:F1:0' },
  ]);
});

test('a refused start, a thrown one and a lead that is no id are sentences, never exceptions', async () => {
  const refused = api({ start: async () => ({ ok: false, error: { code: 'refused', reason: 'no login' } }) });
  expect(await refused.startHelper(JOB)).toEqual({ ok: false, error: 'no login' });
  const thrown = api({ start: async () => Promise.reject(new Error('boom')) });
  expect(await thrown.startHelper(JOB)).toEqual({ ok: false, error: 'boom' });
  const bare = api({ start: async () => Promise.reject('plain') });
  expect(await bare.startHelper(JOB)).toEqual({ ok: false, error: 'plain' });
  expect(await api().startHelper({ ...JOB, lead: '' })).toEqual({
    ok: false,
    error: expect.stringContaining('not a ferret id'),
  });
});

test('a resume is an agent’s, never the daemon’s unfenced recovery', async () => {
  expect(await api().resume(LEAD, 'carry on')).toEqual({ ok: true, value: 'f-2' });
  expect(calls.resume[0]).toEqual([LEAD, 'carry on', { origin: { kind: 'agent' } }]);
  const refused = api({ resume: async () => ({ ok: false, error: { code: 'failed', reason: 'gone' } }) });
  expect(await refused.resume(LEAD, 'x')).toEqual({ ok: false, error: 'gone' });
  const thrown = api({ resume: async () => Promise.reject(new Error('boom')) });
  expect(await thrown.resume(LEAD, 'x')).toEqual({ ok: false, error: 'boom' });
  expect(await api().resume('', 'x')).toEqual({ ok: false, error: expect.stringContaining('not a ferret id') });
});

test('a stop names how and why, and lets a failure through for the caller to say', async () => {
  await api().stop(LEAD, 'polite', 'paused');
  expect(calls.stop[0]).toEqual([LEAD, 'polite', 'paused']);
  await expect(api({ stop: async () => Promise.reject(new Error('stuck')) }).stop(LEAD, 'now', 'x')).rejects.toThrow(
    'stuck',
  );
  await expect(api().stop('', 'now', 'x')).rejects.toThrow();
});

test.each([
  ['its own `signal done` is a CHOSEN end', { state: 'stopped', cause: { kind: 'completed' } }, 'finished'],
  ['the owner’s stop is a CHOSEN end', { state: 'stopped', cause: { kind: 'stopped' } }, 'stopped'],
  ['a crash is nobody’s choice', { state: 'stopped', cause: { kind: 'agent_crashed', exitCode: 1 } }, 'crashed'],
  ['a stop with no cause is nobody’s choice', { state: 'stopped' }, 'crashed'],
  ['a ferret that is not stopped is not one that ended on purpose', { state: 'idle' }, 'crashed'],
  ['a record that is gone is nobody’s choice', undefined, 'crashed'],
])('how a ferret ended: %s', async (_name, record, end) => {
  expect(await api({ get: async () => record }).endOf(LEAD)).toBe(end as never);
});

test('how a ferret ended: a lookup that throws, or an id that is none, reads as a crash', async () => {
  expect(await api({ get: async () => Promise.reject(new Error('down')) }).endOf(LEAD)).toBe('crashed');
  expect(await api().endOf('')).toBe('crashed');
});

test('a resume that Ferrets refuses, throws, or that names no ferret is a sentence, never an exception', async () => {
  const refused = api({ resume: async () => ({ ok: false, error: { reason: 'it is running' } }) });
  expect(await refused.resume('f-9', 'go on')).toEqual({ ok: false, error: 'it is running' });
  const thrown = api({
    resume: async () => {
      throw new Error('the pane is gone');
    },
  });
  expect(await thrown.resume('f-9', 'go on')).toEqual({ ok: false, error: 'the pane is gone' });
  expect(await api().resume('', 'go on')).toEqual({ ok: false, error: ' is not a ferret id' });
});

test('only a ferret whose record PROVES a parent is a helper; no record, no parent or no id is not', async () => {
  const withParent = api({ get: async () => ({ state: 'running', parent: 'lead-1' }) });
  expect(await withParent.isHelper('f-1')).toBe(true);
  const noParent = api({ get: async () => ({ state: 'running' }) });
  expect(await noParent.isHelper('f-1')).toBe(false);
  const unreadable = api({
    get: async () => {
      throw new Error('no record');
    },
  });
  expect(await unreadable.isHelper('f-1')).toBe(false);
  expect(await api().isHelper('')).toBe(false);
});
