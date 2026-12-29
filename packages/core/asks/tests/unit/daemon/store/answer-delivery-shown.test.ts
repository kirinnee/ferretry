import { afterEach, expect, test } from 'bun:test';
import { AsksRetentionDb } from '../../../../daemon/adapters/store/retention-db.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * What the full ask says about its answer's delivery (`AskFull.delivery`): the item's OWN newest line after the latest answer, derived from its
 * messages and never stored. A line the page can draw under "Answered"; an ordinary answer, an open ask and a person's message with the same
 * words carry none.
 */
const FERRET = 'my0abc-12';
const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function world() {
  const rig = await asksRig();
  rigs.push(rig);
  const service = rig.service();
  const ref = await service
    .view(FERRET)
    .raise({ kind: 'yesno', title: 'Carry on?', why: 'why', raisedBy: 'agent', from: FERRET }, { requestId: 'r1' });
  const open = await service.show(ref);
  await service.view('agenda').answer(ref, { effect: 'approve' }, { requestId: 'a1', by: 'host' });
  const effect = await rig.db().read<{ effect_id: string }>("SELECT effect_id FROM outbox WHERE kind = 'deliver'");
  const effectId = effect.ok ? (effect.value[0]?.effect_id ?? '') : '';
  /** The week is over: the item leaves the lists, as the retention job does it. */
  const archive = async (): Promise<void> => {
    expect(await new AsksRetentionDb(rig.store()).archive({ id: ref })).toMatchObject({ result: 'archived' });
    expect((await service.show(ref))?.state).toBe('archived');
  };
  return { service, ref, effectId, open, archive };
}

test('an open ask and an ordinary answer carry no delivery line', async () => {
  const w = await world();
  expect(w.open?.delivery).toBeUndefined();
  expect((await w.service.show(w.ref))?.delivery).toBeUndefined();
});

test('a waiting answer shows its line, and the line says so once it arrived', async () => {
  const w = await world();
  await w.service.answerWaits(w.effectId, 'wren');
  expect((await w.service.show(w.ref))?.delivery).toBe(
    'wren is stopped, so your answer waits. Start it and your answer arrives.',
  );
  await w.service.answerArrived(w.effectId, 'wren');
  expect((await w.service.show(w.ref))?.delivery).toBe('wren has your answer now.');
});

test('the gone line and the not-confirmed line are shown too', async () => {
  const gone = await world();
  await gone.service.answerNeverArrived(gone.effectId, 'wren');
  expect((await gone.service.show(gone.ref))?.delivery).toBe('wren is gone, so your answer did not arrive.');
  const lost = await world();
  await lost.service.answerNotConfirmed(lost.effectId, undefined);
  expect((await lost.service.show(lost.ref))?.delivery).toBe(
    'The ferret may not have your answer: it was typed, but not confirmed. Look in its chat.',
  );
});

test('an archived item goes on saying what became of its answer: it waits, it arrived, or the ferret is gone', async () => {
  const waits = 'wren is stopped, so your answer waits. Start it and your answer arrives.';
  const arrived = await world();
  await arrived.service.answerWaits(arrived.effectId, 'wren');
  await arrived.archive();
  expect((await arrived.service.show(arrived.ref))?.delivery).toBe(waits);
  await arrived.service.answerArrived(arrived.effectId, 'wren');
  expect((await arrived.service.show(arrived.ref))?.delivery).toBe('wren has your answer now.');

  const deleted = await world();
  await deleted.service.answerWaits(deleted.effectId, 'wren');
  await deleted.archive();
  await deleted.service.answerNeverArrived(deleted.effectId, 'wren');
  expect((await deleted.service.show(deleted.ref))?.delivery).toBe('wren is gone, so your answer did not arrive.');

  const ordinary = await world();
  await ordinary.archive();
  expect((await ordinary.service.show(ordinary.ref))?.delivery).toBeUndefined();
});
