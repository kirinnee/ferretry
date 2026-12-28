import { afterEach, expect, test } from 'bun:test';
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
  return { service, ref, effectId, open };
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
