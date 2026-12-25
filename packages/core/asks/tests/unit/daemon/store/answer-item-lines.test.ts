import { afterEach, expect, test } from 'bun:test';
import { SELF_CALLER, requestDigest } from '@ferretry/kernel/worker-db';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * The four lines an item can carry about its OWN answer (waits, arrived, gone, not confirmed), through the real service on a real asks database. Each is one
 * message of the item's own (who = asks), said once, read from the item's own history by its fixed part; a name is said, and with none "The ferret".
 */
const FERRET = 'my0abc-12';
const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function world() {
  const rig = await asksRig();
  rigs.push(rig);
  const ref = await rig
    .service()
    .view(FERRET)
    .raise({ kind: 'yesno', title: 'Carry on?', why: 'why', raisedBy: 'agent', from: FERRET }, { requestId: 'r1' });
  await rig.service().view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
  const effect = await rig.db().read<{ effect_id: string }>("SELECT effect_id FROM outbox WHERE kind = 'deliver'");
  const effectId = effect.ok ? (effect.value[0]?.effect_id ?? '') : '';
  const lines = async (): Promise<readonly string[]> => {
    const read = await rig.db().read<{ text: string }>('SELECT text FROM ask_messages ORDER BY ask_id, seq');
    return read.ok ? read.value.map(row => row.text) : [];
  };
  /** A message of somebody else (who is not asks) on the item, after the answer. */
  const speak = async (who: string, text: string): Promise<void> => {
    const wrote = await rig.db().mutate({
      request: { caller: SELF_CALLER, requestId: `say-${who}-${text}`, digest: requestDigest('say'), result: '{}' },
      statements: [
        {
          sql: 'INSERT INTO ask_messages (ask_id, seq, who, text, at) SELECT id, COALESCE((SELECT MAX(seq) FROM ask_messages), 0) + 1, ?, ?, ? FROM asks ORDER BY id LIMIT 1',
          params: [who, text, '2999-01-01T00:00:00.000Z'],
        },
      ],
    });
    if (!wrote.ok) throw new Error('could not write the message');
  };
  return { rig, effectId, lines, speak, service: rig.service() };
}

test('a line is said with the call name, or "The ferret" with none, and only once however often it is asked', async () => {
  const w = await world();
  expect(w.effectId.startsWith('deliver:')).toBe(true);
  await w.service.answerWaits(w.effectId, 'wren');
  await w.service.answerWaits(w.effectId, 'wren');
  await w.service.answerWaits(w.effectId, undefined);
  expect(await w.lines()).toEqual(['wren is stopped, so your answer waits. Start it and your answer arrives.']);
});

test('no name: "The ferret ..." for each of the four lines', async () => {
  const gone = await world();
  await gone.service.answerNeverArrived(gone.effectId, undefined);
  expect(await gone.lines()).toEqual(['The ferret is gone, so your answer did not arrive.']);
  const lost = await world();
  await lost.service.answerNotConfirmed(lost.effectId, undefined);
  expect(await lost.lines()).toEqual([
    'The ferret may not have your answer: it was typed, but not confirmed. Look in its chat.',
  ]);
  const waited = await world();
  await waited.service.answerWaits(waited.effectId, undefined);
  await waited.service.answerArrived(waited.effectId, undefined);
  expect(await waited.lines()).toEqual([
    'The ferret is stopped, so your answer waits. Start it and your answer arrives.',
    'The ferret has your answer now.',
  ]);
});

test('arrived is said only for an answer that waited, once, and never after the gone line', async () => {
  const plain = await world();
  await plain.service.answerArrived(plain.effectId, 'wren');
  expect(await plain.lines()).toEqual([]);

  const waited = await world();
  await waited.service.answerWaits(waited.effectId, 'wren');
  await waited.service.answerArrived(waited.effectId, 'wren');
  await waited.service.answerArrived(waited.effectId, 'wren');
  expect(await waited.lines()).toEqual([
    'wren is stopped, so your answer waits. Start it and your answer arrives.',
    'wren has your answer now.',
  ]);

  const gone = await world();
  await gone.service.answerWaits(gone.effectId, 'wren');
  await gone.service.answerNeverArrived(gone.effectId, 'wren');
  await gone.service.answerArrived(gone.effectId, 'wren');
  expect((await gone.lines()).at(-1)).toBe('wren is gone, so your answer did not arrive.');
  expect(await gone.lines()).toHaveLength(2);
});

test('the gone and the not-confirmed lines are each said once, and a rename in between never doubles one', async () => {
  const w = await world();
  await w.service.answerNeverArrived(w.effectId, 'wren');
  await w.service.answerNeverArrived(w.effectId, 'nova');
  await w.service.answerNotConfirmed(w.effectId, 'wren');
  await w.service.answerNotConfirmed(w.effectId, 'nova');
  expect(await w.lines()).toEqual([
    'wren is gone, so your answer did not arrive.',
    'wren may not have your answer: it was typed, but not confirmed. Look in its chat.',
  ]);
});

test('a message of somebody else with the same words does not count as the item’s own line', async () => {
  const w = await world();
  await w.speak('owner', 'wren is stopped, so your answer waits.');
  await w.service.answerWaits(w.effectId, 'wren');
  expect((await w.lines()).filter(line => line.includes('Start it and your answer arrives.'))).toHaveLength(1);
});

test('a tell, an answer with no act and an unknown effect have no item: nothing is said', async () => {
  const w = await world();
  await w.service.answerWaits('tell:vault:x', 'wren');
  await w.service.answerArrived('deliver:an_unknown', 'wren');
  await w.service.answerNeverArrived('deliver:an_unknown', 'wren');
  await w.service.answerNotConfirmed('deliver:an_unknown', 'wren');
  expect(await w.lines()).toEqual([]);
});
