import { describe, expect, test } from 'bun:test';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import {
  nextSettledChange,
  placeLedgerRows,
  SETTLED_FRESH_MS,
  SETTLED_ROW_LIFETIME_MS,
  settledForm,
  visibleSettledSends,
} from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { sendReceipt } from '../../../../app/chat/send-receipt-model.ts';
import { MemoryOutboxBackend, SendOutbox } from '../../../../app/composer/send-outbox.ts';
import {
  isNotSent,
  sendAgainRefusal,
  sendNotSentAgain,
  sentAgainAs,
  watchRefusals,
  withoutSentAgain,
} from '../../../../app/queue/not-sent.ts';
import { joinQueue } from '../../../../app/queue/send-queue.ts';

const T0 = Date.parse('2026-10-30T10:00:00.000Z');
const at = (ms: number): string => new Date(T0 + ms).toISOString();

const message = (overrides: Partial<Record<keyof QueuedMessage, unknown>> = {}): QueuedMessage =>
  ({
    v: 1,
    id: 'm1',
    sender: 'human',
    by: { kind: 'owner' },
    text: 'ship it',
    attachmentIds: [],
    enqueuedAt: at(0),
    state: 'failed',
    stateAt: at(1_000),
    failure: 'the ferret is stopped, so nothing was typed',
    revision: 1,
    ...overrides,
  }) as QueuedMessage;

const row = (overrides: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: 'm1',
  acceptedAt: at(10),
  message: 'ship it',
  attachmentIds: [],
  fate: 'accepted',
  senderKind: 'human',
  ...overrides,
});

const only = (rows: readonly LedgerSendRecord[]): LedgerSendRecord => {
  expect(rows).toHaveLength(1);
  return rows[0]!;
};

describe('a message the queue gave back without typing it', () => {
  test('is not sent, whether the ledger has no row of it, or one that was taken back, or one proved absent', () => {
    for (const ledger of [[], [row({ withdrawn: true })], [row({ fate: 'timed_out', retryable: true })]]) {
      const record = only(joinQueue(ledger, [message()]));
      expect(isNotSent(record)).toBe(true);
      expect(record.withdrawn).toBeUndefined();
      expect(sendReceipt(record)).toMatchObject({ kind: 'failed', name: 'Not sent', chip: 'not sent' });
      // It has a row in the chat, once.
      expect(placeLedgerRows([], [record], T0 + 60_000)).toHaveLength(1);
    }
  });

  test('one that may have landed, and one whose ferret ended before it could be looked for, are not: they keep their own words', () => {
    expect(isNotSent(only(joinQueue([row({ fate: 'unaccounted' })], [message()])))).toBe(false);
    const ended = row({ fate: 'timed_out', unaccountedReason: 'ferret_ended' });
    expect(isNotSent(only(joinQueue([ended], [message()])))).toBe(false);
    expect(isNotSent(only(joinQueue([], [message({ state: 'queued' })])))).toBe(false);
  });

  test('a ferret’s, Ferretry’s and a feature’s own message is never the person’s to send again, and one taken back stays away', () => {
    for (const other of [
      { sender: 'agent', from: 'f2', fromName: 'rhett', by: { kind: 'ferret' } },
      { sender: 'daemon', by: { kind: 'ferretry', feature: 'Board' } },
      { sender: 'human', by: { kind: 'owner', feature: 'Agenda' } },
    ]) {
      expect(isNotSent(only(joinQueue([], [message(other)])))).toBe(false);
      expect(only(joinQueue([row({ withdrawn: true })], [message(other)])).withdrawn).toBe(true);
    }
    expect(only(joinQueue([row({ withdrawn: true })], [message({ state: 'cancelled' })])).withdrawn).toBe(true);
  });

  test('stands whole until it is sent again or put away, for a day from when it was written', () => {
    const record = only(joinQueue([], [message()]));
    const later = T0 + 60 * SETTLED_FRESH_MS;
    expect(settledForm(record, later)).toBe('fresh');
    expect(settledForm(record, later, new Set(['m1']))).toBe('expanded');
    expect(settledForm({ ...record, fate: 'unaccounted' }, later)).toBe('slim');
    expect(visibleSettledSends([record], later)).toHaveLength(1);
    expect(visibleSettledSends([record], T0 + SETTLED_ROW_LIFETIME_MS)).toHaveLength(0);
    expect(nextSettledChange([record], later)).toBe(T0 + SETTLED_ROW_LIFETIME_MS);
  });
});

describe('sending it again', () => {
  const FILES =
    '\n\nAttached files — open them from these paths:\n- /state/sessions/f1/attachments/att_1/basket.png (image/png)';

  const rig = () => {
    const state = { refuse: undefined as string | undefined };
    const asked: { readonly input: unknown; readonly id: string }[] = [];
    const device = (): SendOutbox =>
      new SendOutbox({
        backend: new MemoryOutboxBackend(),
        mintId: () => 'minted',
        resolve: async () => ({
          send: async (_ferret, input, id) => {
            asked.push({ input, id });
            if (state.refuse !== undefined) throw Object.assign(new Error(state.refuse), { status: 409 });
            return { disposition: 'queued' };
          },
          upload: async () => 'att',
        }),
        setTimer: () => undefined,
        clearTimer: () => undefined,
      });
    return { state, asked, device };
  };
  const where = (outbox: SendOutbox | null) => ({ outbox, daemonId: 'd1', ferretId: 'f1' });
  const record = (text = 'ship it', attachmentIds: string[] = []): LedgerSendRecord =>
    only(joinQueue([], [message({ text, attachmentIds })]));

  test('every press of every device names one and the same new message, and the next one after that', async () => {
    const { asked, device } = rig();
    const mine = device();
    await Promise.all([sendNotSentAgain(where(mine), record()), sendNotSentAgain(where(mine), record())]);
    await sendNotSentAgain(where(device()), record());
    expect(new Set(asked.map(each => each.id))).toEqual(new Set(['m1-again-1']));
    expect(sentAgainAs('m1-again-1')).toBe('m1-again-2');
    expect(sentAgainAs('m1-again-9')).toBe('m1-again-10');
  });

  test('its files go with it, by their ids and names, and the words go without the machine’s list; a list it cannot read stays whole', async () => {
    const { asked, device } = rig();
    await sendNotSentAgain(where(device()), record(`look at this${FILES}`, ['att_1']));
    expect(asked[0]?.input).toMatchObject({
      message: 'look at this',
      attachmentIds: ['att_1'],
      attachmentNames: ['basket.png'],
    });
    await sendNotSentAgain(where(device()), record(FILES.trimStart(), ['att_1']));
    expect(asked[1]?.input).toMatchObject({ message: 'See the attached files.', attachmentIds: ['att_1'] });
    const copied = `look at this${FILES.replace('/f1/', '/another/')}`;
    await sendNotSentAgain(where(device()), record(copied));
    expect(asked[2]?.input).toMatchObject({ message: copied });
    expect((asked[2]?.input as { attachmentIds?: readonly string[] } | undefined)?.attachmentIds ?? []).toEqual([]);
  });

  test('a refusal is kept in the machine’s own words for whichever row is left; the next press forgets it', async () => {
    const { state, device } = rig();
    state.refuse = 'this device may only read';
    let told = 0;
    const leave = watchRefusals(() => (told += 1));
    expect(await sendNotSentAgain(where(device()), record())).toBe(false);
    expect(sendAgainRefusal('m1')).toBe('this device may only read');
    expect(sendAgainRefusal('m1-again-1')).toBe('this device may only read');
    leave();
    expect(told).toBe(2);
    state.refuse = undefined;
    expect(await sendNotSentAgain(where(device()), record())).toBe(true);
    expect([told, sendAgainRefusal('m1'), sendAgainRefusal('m1-again-1')]).toEqual([2, undefined, undefined]);
    expect(await sendNotSentAgain(where(null), record())).toBe(false);
    expect(sendAgainRefusal('m1')).toContain('no way to send from here');
    state.refuse = '';
    expect(await sendNotSentAgain(where(device()), record())).toBe(false);
    expect(sendAgainRefusal('m1')).toBe('It was refused.');
  });

  test('the new message stands for the old one: two rows never say the same words', () => {
    const again = message({ id: 'm1-again-1', state: 'queued' });
    const joined = joinQueue([], [message(), again, message({ id: 'other' })]);
    expect(withoutSentAgain(joined).map(each => each.sendId)).toEqual(['m1-again-1', 'other']);
    // The new one was given back too: it stands there with its own button, and that press gets an id of its own.
    const twice = withoutSentAgain(joinQueue([], [message(), message({ id: 'm1-again-1' })]));
    expect(twice.map(each => [each.sendId, isNotSent(each), sentAgainAs(each.sendId)])).toEqual([
      ['m1-again-1', true, 'm1-again-2'],
    ]);
    const plain = joinQueue([], [again]);
    expect(withoutSentAgain(plain)).toBe(plain);
  });
});
