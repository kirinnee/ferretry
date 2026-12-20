import { expect, test } from 'bun:test';
import type { Runner } from '../../../../contract/index.ts';
import { PERSON_ORIGIN } from '../../../../contract/index.ts';
import { InstantSchema } from '@ferretry/std';
import { additivesFixture, type AdditivesOptions } from './additives-fixture.ts';

const WRITTEN = InstantSchema.parse('2026-12-01T09:00:00.000Z');
const readFailure = async (): Promise<never> => {
  throw new Error('Invented read failure.');
};

async function running(options: AdditivesOptions = {}) {
  const fixture = additivesFixture(options);
  await fixture.service.resume(fixture.id, undefined, { origin: PERSON_ORIGIN });
  const seam = await fixture.service.harness(fixture.id);
  if (seam === undefined) throw new Error('the running fixture must have a harness seam');
  return { ...fixture, seam };
}

test('an unreadable pre-delivery look keeps the guarded typed delivery available', async () => {
  const fixture = await running();
  const runner: Runner = fixture.runner;
  runner.look = readFailure;
  expect(await fixture.seam.deliver({ text: 'Invented note.', typedOnly: true })).toEqual({
    ok: true,
    value: 'turn-started',
  });
  expect(fixture.runner.deliveries.map(entry => entry.delivery.text)).toEqual(['Invented note.']);
});

test('an unavailable injection and unreadable look fall back once to the guarded pane', async () => {
  const fixture = await running();
  fixture.harness.inject = async () => 'unavailable';
  const runner: Runner = fixture.runner;
  runner.look = readFailure;
  expect(await fixture.seam.queue('Invented queued note.')).toEqual({ ok: true, value: 'left' });
  expect(fixture.runner.deliveries.map(entry => entry.delivery.text)).toEqual(['Invented queued note.']);
  expect(fixture.runner.queued).toEqual([]);
});

test('a rejected pane observation answers no_pane and types nothing', async () => {
  const fixture = await running();
  const runner: Runner = fixture.runner;
  runner.observe = readFailure;
  expect(await fixture.seam.observe?.()).toEqual({ ok: false, error: { refused: 'no_pane' } });
  expect(fixture.runner.deliveries).toEqual([]);
});

test('a rejected form capture answers no_pane and presses nothing', async () => {
  const fixture = await running();
  const runner: Runner = fixture.runner;
  runner.formCapture = readFailure;
  expect(await fixture.seam.form?.capture()).toEqual({ ok: false, error: { refused: 'no_pane' } });
  expect(fixture.runner.formKeys).toEqual([]);
});

test('a rejected reply-pane capture answers no_pane without quoting the failure', async () => {
  const fixture = await running();
  const runner: Runner = fixture.runner;
  runner.replyPane = readFailure;
  expect(await fixture.seam.replyPane?.()).toEqual({ ok: false, error: { refused: 'no_pane' } });
  expect(fixture.runner.deliveries).toEqual([]);
});

test('an unreadable asked-question file answers no question', async () => {
  const fixture = await running({
    session: { prepare: async () => {}, stamp: async () => {}, carry: async () => {}, askedQuestion: readFailure },
  });
  expect(await fixture.seam.askedQuestion?.()).toBeUndefined();
  expect(fixture.runner.deliveries).toEqual([]);
});

test('an unreadable transcript stamp leaves the question unproved and keeps its own payload', async () => {
  const asked = { payload: '{"demo":"invented question"}', writtenAt: WRITTEN };
  const fixture = await running({
    session: {
      prepare: async () => {},
      stamp: async () => {},
      carry: async () => {},
      askedQuestion: async () => asked,
    },
  });
  fixture.harness.transcriptStamp = readFailure;
  expect(await fixture.seam.askedQuestion?.()).toEqual(asked);
  expect(fixture.runner.deliveries).toEqual([]);
});
