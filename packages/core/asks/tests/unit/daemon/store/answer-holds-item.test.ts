import { afterEach, expect, test } from 'bun:test';
import { deliveryText, itemOfAsk, itemOfRound, readOwnerReply } from '../../../../contract/v2/index.ts';
import { type AsksRig, asksRig } from '../../../support/daemon/asks-db-rig.ts';

/**
 * What a ferret is told when the owner answers: the text holds the item as it was read (its question and ALL its choices, the pressed one marked),
 * made by ONE function in the contract, so the machine's text of a press and the device's are the same words. Real asks.sqlite, real service.
 */
const FERRET = 'my0abc-12';
const rigs: AsksRig[] = [];
afterEach(async () => {
  for (const rig of rigs.splice(0)) await rig.dispose();
});

async function told(
  ask: Parameters<ReturnType<AsksRig['service']>['view']>[0] extends string ? Record<string, unknown> : never,
  answer: Record<string, unknown>,
) {
  const rig = await asksRig();
  rigs.push(rig);
  const service = rig.service();
  const ref = await service
    .view(FERRET)
    .raise(
      { title: 'Carry on?', why: 'Shall I go on with the rows?', raisedBy: 'agent', from: FERRET, ...ask } as never,
      { requestId: 'r1' },
    );
  await service.view('agenda').answer(ref, answer as never, { requestId: 'a1', by: 'host' });
  const read = await rig.db().read<{ payload: string }>("SELECT payload FROM outbox WHERE kind = 'deliver'");
  const payload = read.ok ? read.value[0]?.payload : undefined;
  return { ref, text: payload === undefined ? '' : (JSON.parse(payload) as { text: string }).text };
}

test('a yes or no: the question and Yes / No, the pressed one marked', async () => {
  const sent = await told({ kind: 'yesno' }, { effect: 'approve' });
  const part = readOwnerReply(sent.text)?.parts[0];
  expect(part?.asked?.[0]?.question).toBe('Shall I go on with the rows?');
  expect(sent.text).toContain('What you asked: Shall I go on with the rows?');
});

test('a permission: Approve and Reject, the pressed one marked', async () => {
  const sent = await told({ kind: 'permission' }, { effect: 'approve' });
  expect(sent.text).toContain('The choices: Approve (picked) | Reject');
});

test('a choice: every option, the pressed one marked', async () => {
  const sent = await told(
    { kind: 'choice', options: [{ label: 'Roses' }, { label: 'Ferns' }, { label: 'Both' }] },
    { effect: 'choose', choice: 'Ferns', text: 'only the front row' },
  );
  expect(sent.text).toContain('The choices: Roses | Ferns (picked) | Both');
  expect(readOwnerReply(sent.text)?.parts[0]?.words).toBe('only the front row');
});

test('an update with words: the question is its sentence, with no choices', async () => {
  const sent = await told({ kind: 'notice' }, { effect: 'done', text: 'thanks, and one more thing' });
  expect(sent.text).toContain('What you asked: Shall I go on with the rows?');
  expect(sent.text).not.toContain('The choices:');
  expect(readOwnerReply(sent.text)?.parts[0]?.words).toBe('thanks, and one more thing');
});

test("the text the machine writes is the text of the one function: letter for letter the same as the device's", async () => {
  const sent = await told({ kind: 'permission' }, { effect: 'approve' });
  const item = itemOfAsk({ id: sent.ref, title: 'Carry on?', kind: 'permission', why: 'Shall I go on with the rows?' });
  expect(sent.text).toBe(
    deliveryText(`^${sent.ref}`, 'Carry on?', { effect: 'approve' }, 'host', undefined, undefined, undefined, item),
  );
});

test("an agenda round: the question is the need of its page, a choice's options are those of the round asked last, a form asks each field its own question", () => {
  const agenda = {
    premise: 'The beds',
    whereWeAre: 'Roses are dry.\n\nWhich bed shall I water first?',
    rounds: [
      {
        action: {
          type: 'choice' as const,
          options: [
            { id: 'roses', label: 'Roses' },
            { id: 'ferns', label: 'Ferns' },
          ],
          recommended: 'roses',
          why: 'dry',
        },
      },
    ],
  };
  const choice = itemOfRound('A5', 'Which bed first', agenda);
  expect(choice.questions[0]?.question).toBe('Which bed shall I water first?');
  expect(choice.questions[0]?.choices.map(each => each.id)).toEqual(['roses', 'ferns']);
  const form = itemOfRound('^A6', 'Details', {
    ...agenda,
    rounds: [
      {
        action: {
          type: 'form' as const,
          fields: [
            { id: 'when', type: 'text' as const, label: 'When shall I come?' },
            { id: 'size', type: 'yesno' as const, label: 'Is the can big?' },
          ],
        },
      },
    ],
  });
  expect(form.id).toBe('A6');
  expect(form.questions.map(each => each.question)).toEqual(['When shall I come?', 'Is the can big?']);
  expect(form.questions[1]?.choices.map(each => each.label)).toEqual(['Yes', 'No']);
  const gotIt = itemOfRound('A7', 'Heads up', { ...agenda, rounds: [{ action: { type: 'got-it' as const } }] });
  expect(gotIt.questions[0]?.choices).toEqual([]);
});
