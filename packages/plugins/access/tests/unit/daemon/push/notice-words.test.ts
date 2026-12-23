/**
 * The words of the pushes Access sends, with the WORST input: the longest ask title, a device with a long name, exports of long
 * account names. A push has a title (at most 40 characters) and a body (at most 120); both go through the checker as the title and
 * the first line of `why`, the way the Agenda's buzz test does.
 */
import { describe, expect, test } from 'bun:test';
import { type BuzzWords, AGENDA_PUSH_BODY_LENGTH, AGENDA_PUSH_TITLE_LENGTH } from '@ferretry/core-asks/contract/v2';
import { noticeWordFaults } from '@ferretry/core-asks/contract/v2/testing';
import type { AccessApi, Buzz } from '../../../../contract/index.ts';
import { AskBuzzer, type AskBuzzLedger } from '../../../../daemon/lib/push/ask-buzz.ts';
import { ownerValueAlert } from '../../../../daemon/lib/push/owner-value-alert.ts';
import type { BuzzableAsk } from '../../../../daemon/lib/push/ask-buzz-moment.ts';

/** What is wrong with a push, in sentences; empty when nothing is. */
const faults = (push: Pick<BuzzWords, 'title' | 'body'>): string[] => [
  ...(push.title.length > AGENDA_PUSH_TITLE_LENGTH ? [`the title is ${push.title.length} characters`] : []),
  ...(push.body.length > AGENDA_PUSH_BODY_LENGTH ? [`the body is ${push.body.length} characters`] : []),
  ...noticeWordFaults({ title: push.title, why: push.body }),
];

const LONG = Array.from({ length: 30 }, (_, index) => `word${String(index)}`).join(' ');

describe('the push of an ask', () => {
  const memory = (): AskBuzzLedger => {
    const keys = new Set<string>();
    return {
      has: async key => keys.has(key),
      append: async record => void keys.add(record.key),
      forget: async key => void keys.delete(key),
    };
  };

  test('says a title and a body within the rules for the longest ask title, on a ferret or on no ferret', async () => {
    const sent: BuzzWords[] = [];
    const buzzer = new AskBuzzer({
      ledger: memory(),
      buzz: async words => {
        sent.push(words);
        return 1;
      },
      now: () => 0 as never,
    });
    const ask = (id: string, extra: Partial<BuzzableAsk>): BuzzableAsk => ({
      id: id as BuzzableAsk['id'],
      title: LONG,
      state: 'open',
      waiting: 'owner',
      type: 'notice',
      urgency: 3,
      about: { kind: 'ferret', ref: 'f1' },
      raisedBy: 'daemon',
      ...extra,
    });
    await buzzer.buzz(ask('A1', {}));
    await buzzer.buzz(ask('A2', { about: { kind: 'machine' } }));
    await buzzer.buzz(ask('A3', { type: 'task', about: { kind: 'task', ref: 'F3' } }));
    expect(sent).toHaveLength(3);
    for (const words of sent) expect(faults(words)).toEqual([]);
  });
});

describe('the push of an export or a reveal', () => {
  const sendWith = async (name: string | undefined, target: Parameters<typeof ownerValueAlert>[1]['target']) => {
    const buzzes: Buzz[] = [];
    const access = {
      devices: async () => (name === undefined ? [] : [{ id: 'fy_device_id_x', name }]),
      buzz: async (message: Buzz) => {
        buzzes.push(message);
        return 1;
      },
    } as unknown as AccessApi;
    await ownerValueAlert(access, { device: 'fy_device_id_x', target });
    return buzzes;
  };

  test('say a body within the rules for a device with a long name and accounts with long names', async () => {
    const accounts = [
      'A very long account label '.repeat(4),
      'Another long label '.repeat(4),
      'Third '.repeat(8),
      'Fourth',
    ];
    for (const name of ['My phone', 'A phone with a really long name '.repeat(5), undefined]) {
      const [exported] = await sendWith(name, { kind: 'export', accounts } as never);
      expect(exported).toBeDefined();
      expect(faults(exported as Buzz as never)).toEqual([]);
      const [revealed] = await sendWith(name, { kind: 'account', account: accounts[0] as string, field: 'password' });
      expect(faults(revealed as Buzz as never)).toEqual([]);
    }
  });
});
