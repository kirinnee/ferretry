import { afterEach, beforeEach, expect, test } from 'bun:test';
import { readdir } from 'node:fs/promises';
import { AGENDA_NOT_CARRIED, agendaStep } from '../../src/steps/agenda.ts';
import { STEPS } from '../../src/steps/index.ts';
import { fixture } from './ferret-fixture.ts';

/**
 * Asks start empty in 5.0 (owner decision 2026-12-12; Asks v2 has no importer). The step says so plainly, counts as done,
 * writes nothing, and the same sentence reaches the report. The CI boot check (`fixtures/boot-v5.ts`) asserts it from
 * v5's side.
 */
let f: Awaited<ReturnType<typeof fixture>>;
beforeEach(async () => {
  f = await fixture();
});
afterEach(async () => {
  await f.clean();
});

test('v4 agenda files are not carried: the step is not-carried, says so, and writes nothing into v5', async () => {
  await f.session('f1');
  await f.put('state/sessions/f1/agenda.json', { version: 4, sessionId: 'f1', nextId: 2, entries: [] });
  await f.put('state/machine-agenda/agenda.json', { version: 4, sessionId: 'machine-agenda', nextId: 1, entries: [] });
  const report = await agendaStep.run(f.ctx());
  expect(report.status).toBe('not-carried');
  expect(report.note).toBe(AGENDA_NOT_CARRIED);
  expect(AGENDA_NOT_CARRIED).toBe('Not carried: Asks start empty in 5.0');
  expect(report.kept).toEqual([]);
  expect(report.notCarried.length).toBeGreaterThan(0);
  const written = await readdir(f.to).catch(() => []);
  expect(written).not.toContain('state');
});

test('a dry run says the same', async () => {
  const report = await agendaStep.run(f.ctx(true));
  expect(report.status).toBe('not-carried');
});

test('the step stays in the table, so the report lists it and a complete conversion still counts it as done', () => {
  expect(STEPS.map(step => step.id)).toContain('asks');
});
