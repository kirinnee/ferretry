import { expect, test } from 'bun:test';
import { ferretId } from '../../../../contract/testing/index.ts';
import instructionsPart from '../../../../daemon/features/instructions-part.feature.ts';
import type { FerretsContext } from '../../../../daemon/features/types.ts';

const LEAD = ferretId('f1');
const HELPER = ferretId('f2');
const ferrets = new Map<string, object>([
  [LEAD, { id: LEAD, role: 'lead', mode: 'interactive' }],
  [HELPER, { id: HELPER, role: 'helper', mode: 'auto', birth: 'ferret' }],
]);
const AGENDA = [
  { plugin: 'agenda', id: 'agenda', text: 'Agenda: for everybody.\n', when: { role: 'any' } },
  { plugin: 'agenda', id: 'agenda-lead', text: 'Agenda: for a lead.', when: { role: 'lead' } },
  { plugin: 'agenda', id: 'agenda-off', text: 'Agenda: while the Board is off.', when: { withoutPlugin: 'board' } },
  { plugin: 'agenda', id: 'agenda-background', text: 'Agenda: in the background.', when: { background: true } },
  { plugin: 'topics', id: 'topics', text: 'Topics: not asked for.', when: {} },
];

/** `GET /v1/instructions/:part` as `ferret` asks it, or as nobody's ferret. */
const ask = async (part: string, ferret?: string, instructions: readonly object[] = AGENDA): Promise<unknown> => {
  const context = {
    kernel: { snapshot: { current: () => ({ instructions }) } },
    registry: { get: (id: string) => ferrets.get(id) },
    late: {},
  } as unknown as FerretsContext;
  const route = instructionsPart.register(context)?.routes?.['GET /v1/instructions/:part'];
  if (route === undefined) throw new Error('setup');
  const answer = await route({
    params: new Map([['part', part]]),
    ...(ferret === undefined ? {} : { credential: { kind: 'authenticated', tokenClass: 'ferret', ferret } }),
  } as never);
  return JSON.parse(String((answer as { body: unknown }).body));
};

test('a part is said for the role of the ferret that asks, and only in the form for what is on', async () => {
  const lead = { part: 'agenda', text: 'Agenda: for everybody.\n\nAgenda: for a lead.' };
  expect(await ask('agenda', LEAD)).toEqual(lead);
  expect(await ask('agenda')).toEqual(lead);
  expect(await ask('agenda', HELPER)).toEqual({
    part: 'agenda',
    text: 'Agenda: for everybody.\n\nAgenda: in the background.',
  });
});

test('a part nobody knows, and one this computer has no words for, are refused by name', async () => {
  await expect(ask('weather', LEAD)).rejects.toThrow('no part "weather": agenda, work, topics, changed');
  await expect(ask('work', LEAD)).rejects.toThrow('this computer has no instructions for work right now');
});
