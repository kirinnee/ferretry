/**
 * THE OWNER'S ANSWER ON AN ITEM, IN THE CHAT FROM THE PRESS ON: this device's row, then the machine's, by the same calls the chat makes in the
 * same order. At every step of its way it is ONE row under one id; what another device answered on the same round is never taken for ours.
 */
import { afterEach, describe, expect, test } from 'bun:test';
import { type Mounted, interact, mount, must, WithAppHooks } from '@ferretry/app/testing';
import { besideMachines, joinDeviceReplies, useDeviceReplies } from '../../../../app/chat/device-replies.ts';
import { LedgerMessage } from '../../../../app/chat/ledger-message.tsx';
import { placeLedgerRows } from '../../../../app/chat/ledger-placement.ts';
import type { LedgerSendRecord } from '../../../../app/chat/send-ledger.ts';
import { sendReceipt } from '../../../../app/chat/send-receipt-model.ts';
import type { TranscriptEntry } from '../../../../app/chat/transcript-entries.ts';
import { hideWaiting, machineShownIds } from '../../../../app/chat/waiting-fold.ts';
import { joinOutbox } from '../../../../app/queue/send-queue.ts';
import {
  CONVERSATION_APP_HOOKS,
  CONVERSATION_DEVICE_REPLIES_HOOK,
  type ConversationDeviceReplies,
  type DeviceReply,
} from '../../../../contract/app-hooks.ts';

const T0 = Date.parse('2026-12-29T20:00:00.000Z');
const at = (ms: number): string => new Date(T0 + ms).toISOString();
const ID = 'deliver:an_1';
const SAID = 'The owner answered ^A5 (Which bed first): chose\nFerns (ferns)\nthe front row';
const OTHER = 'The owner answered ^A5 (Which bed first): chose\nRoses (roses)';

const reply = (over: Partial<DeviceReply> = {}): DeviceReply => ({
  key: 'req-1',
  id: ID,
  ferretId: 's',
  message: SAID,
  createdAt: at(0),
  phase: 'sending',
  ...over,
});
const machine = (over: Partial<LedgerSendRecord> = {}): LedgerSendRecord => ({
  sendId: ID,
  acceptedAt: at(100),
  message: SAID,
  attachmentIds: [],
  fate: 'accepted',
  senderKind: 'human',
  queue: { state: 'queued', stateAt: at(100), revision: 1, by: { kind: 'owner', feature: 'Asks' } },
  ...over,
});
const DELIVERED = machine({
  fate: 'delivered',
  fateAt: at(3_000),
  queue: { state: 'delivered', stateAt: at(3_000), revision: 2 },
});
const LANDED: readonly TranscriptEntry[] = [{ id: 'u1', kind: 'user', text: SAID, at: T0 + 2_900 }];

/** What the chat draws, and what it tells the half that holds the replies. */
const chat = (
  replies: readonly DeviceReply[],
  machines: readonly LedgerSendRecord[],
  transcript: readonly TranscriptEntry[] = [],
  now = T0 + 5_000,
) => {
  const joined = joinDeviceReplies(machines, replies, machineShownIds(transcript, machines, now));
  const drawn = hideWaiting(placeLedgerRows(transcript, joined.rows, now)).filter(
    entry => entry.kind === 'user' || entry.kind === 'ledger',
  );
  return {
    ...joined,
    drawn: drawn.map(entry => [entry.send?.sendId ?? entry.ledger?.sendId ?? entry.id, entry.text]),
    records: drawn.map(entry => entry.send ?? entry.ledger),
  };
};

describe('from the press to the transcript', () => {
  const sent = reply({ phase: 'sent' });
  const steps: readonly (readonly [string, ReturnType<typeof chat>])[] = [
    ['the press', chat([reply()], [])],
    ['the machine away', chat([reply({ phase: 'waiting' })], [])],
    ['its queue row before the POST’s answer', chat([reply()], [machine()])],
    ['the POST answered, no row yet', chat([sent], [])],
    ['the POST answered, waiting in the queue', chat([sent], [machine()])],
    ['typed', chat([sent], [machine({ queue: { state: 'typing', stateAt: at(200), revision: 1 } })])],
    ['delivered, the transcript late', chat([sent], [DELIVERED])],
    ['delivered, in the transcript', chat([sent], [DELIVERED], LANDED)],
    ['let go', chat([], [DELIVERED], LANDED)],
  ];
  for (const [name, step] of steps)
    test(`${name}: one row, the same id`, () => expect(step.drawn).toEqual([[ID, SAID]]));

  test('this device is told when the machine’s row stands by itself, and before that who still holds it', () => {
    expect(chat([sent], [machine()])).toMatchObject({ shown: [], held: ['req-1'] });
    expect(chat([sent], [DELIVERED])).toMatchObject({ shown: [], held: [] });
    expect(chat([sent], [DELIVERED], LANDED)).toMatchObject({ shown: ['req-1'], held: [] });
  });

  test('it says what a typed message of this device says at the same step, and never by itself that the ferret has it', () => {
    /** The same step of a message typed in the chat's own box, by the join the chat uses for those. */
    const typed = (phase: 'sending' | 'waiting' | 'sent', machines: readonly LedgerSendRecord[] = []) => {
      const entry = { id: ID, message: SAID, createdAt: at(0), attachmentIds: [], files: [], phase } as never;
      return sendReceipt(must(joinOutbox(machines, [entry], new Set())[0], 'the typed row')).name;
    };
    const said = (each: DeviceReply, machines: readonly LedgerSendRecord[] = []) =>
      sendReceipt(must(joinDeviceReplies(machines, [each], new Set()).rows[0], 'our row')).name;
    const typing = machine({ queue: { state: 'typing', stateAt: at(200), revision: 1 } });
    const names = [
      [said(reply()), typed('sending')],
      [said(reply({ phase: 'waiting' })), typed('waiting')],
      [said(sent), typed('sent')],
      [said(sent, [machine()]), typed('sent', [machine()])],
      [said(sent, [typing]), typed('sent', [typing])],
      [said(sent, [DELIVERED]), typed('sent', [DELIVERED])],
    ];
    expect(names.map(([ours]) => ours)).toEqual([
      'Sending',
      'Queued on this phone',
      'Sent',
      'Queued',
      'Sending',
      'Delivered',
    ]);
    for (const [ours, theirs] of names) expect(ours).toBe(theirs);
  });

  test('one that nobody looked at for long is drawn while the machine holds it, and else not at all', () => {
    const old = reply({ phase: 'sent', old: true });
    expect(chat([old], [machine()])).toMatchObject({ drawn: [[ID, SAID]], held: ['req-1'] });
    expect(chat([old], []).drawn).toEqual([]);
    expect(joinDeviceReplies([DELIVERED], [old], new Set()).rows).toEqual([DELIVERED]);
    expect(chat([old], [DELIVERED], LANDED)).toMatchObject({ drawn: [[ID, SAID]], shown: ['req-1'] });
  });

  test('the machine sends it again under its next id: that row takes ours too', () => {
    const again = { ...DELIVERED, sendId: `${ID}~2` };
    expect(chat([sent], [again], LANDED)).toMatchObject({ drawn: [[`${ID}~2`, SAID]], shown: ['req-1'] });
    expect(chat([sent], [machine({ sendId: `${ID}~2` })]).drawn).toEqual([[`${ID}~2`, SAID]]);
  });
});

describe('the same round answered elsewhere with other words', () => {
  const theirs = machine({ ...DELIVERED, message: OTHER });
  const landed: readonly TranscriptEntry[] = [{ id: 'u1', kind: 'user', text: OTHER, at: T0 + 2_900 }];
  const no = reply({ refused: 'It was answered on another device: Roses.', phase: 'waiting' });

  test('the machine’s row first, then the refusal: ours stands beside it at every step', () => {
    for (const ours of [reply(), no])
      expect(chat([ours], [theirs], landed)).toMatchObject({
        drawn: [
          [ID, OTHER],
          [besideMachines(ID), SAID],
        ],
        shown: [],
      });
  });

  test('the refusal first, then the machine’s row: the same end', () => {
    expect(chat([no], []).drawn).toEqual([[ID, SAID]]);
    const both = chat([no], [theirs], landed);
    expect(both.drawn.map(([id]) => id)).toEqual([ID, besideMachines(ID)]);
    expect(sendReceipt(must(both.records[1], 'our row'))).toMatchObject({
      name: 'Not sent',
      detail: 'It was answered on another device: Roses.',
    });
  });
});

describe('an id made of who gives it', () => {
  const OLD_KIND = 'The owner answered ^A7 (Carry on): approve';
  const ours = reply({ id: 'deliver:an_name_at_the_press', message: OLD_KIND, byGiver: true });
  const theirs = machine({ sendId: 'deliver:an_name_at_the_send', message: OLD_KIND });

  test('this device was paired anew before it went out: the machine’s row takes ours, never two', () => {
    expect(chat([ours], [theirs])).toMatchObject({ drawn: [[theirs.sendId, OLD_KIND]], held: ['req-1'] });
    const done = { ...DELIVERED, sendId: theirs.sendId, message: OLD_KIND };
    expect(chat([ours], [done], [{ id: 'u1', kind: 'user', text: OLD_KIND, at: T0 + 2_900 }])).toMatchObject({
      drawn: [[theirs.sendId, OLD_KIND]],
      shown: ['req-1'],
    });
  });

  test('an earlier answer of the same words, a typed message of the same words, and an id of a round are another thing', () => {
    const { rows } = joinDeviceReplies([machine({ ...theirs, acceptedAt: at(-60_000) })], [ours], new Set());
    expect(rows.map(row => row.sendId)).toEqual([theirs.sendId, ours.id]);
    const typed = joinDeviceReplies([machine({ ...theirs, sendId: 'typed-1' })], [ours], new Set());
    expect(typed.rows.map(row => row.sendId)).toEqual(['typed-1', ours.id]);
    const { byGiver: _none, ...round } = ours;
    expect(joinDeviceReplies([theirs], [round], new Set()).rows).toHaveLength(2);
  });
});

test('the machine held it and lets it go without a trace: the row is over at once', () => {
  expect(chat([reply({ phase: 'sent', wasHeld: true })], []).drawn).toEqual([]);
  expect(chat([reply({ phase: 'sent', wasHeld: true })], [DELIVERED]).drawn).toEqual([[ID, SAID]]);
});

test('the round answered again after a refusal: one row, with the words given last', () => {
  const again = reply({ key: 'req-2', message: OTHER, createdAt: at(50) });
  const { rows } = joinDeviceReplies([], [reply({ refused: 'Not now.' }), again], new Set());
  expect(rows.map(row => row.message)).toEqual([OTHER]);
});

test('twenty answers at once: twenty rows, whichever the machine has already', () => {
  const ids = Array.from({ length: 20 }, (_, n) => `deliver:an_${n}`);
  const words = (n: number) => SAID.replace('^A5', `^A${n + 1}`);
  const replies = ids.map((id, n) =>
    reply({ id, key: id, message: words(n), createdAt: at(n), phase: n < 10 ? 'sent' : 'sending' }),
  );
  const machines = ids.slice(0, 13).map((sendId, n) => machine({ sendId, message: words(n), acceptedAt: at(n) }));
  const { drawn } = chat(replies, machines);
  expect(drawn.map(([id]) => id).sort()).toEqual([...ids].sort());
});

const views: Mounted[] = [];
afterEach(async () => {
  for (const view of views.splice(0)) await view.unmount();
});

describe('on the page', () => {
  test('a row of ours offers its words and nothing else: no Edit, no Cancel, no Send again, no Dismiss', async () => {
    for (const each of [reply({ createdAt: at(-60_000_000) }), reply({ refused: 'No.', createdAt: at(-60_000_000) })]) {
      const record = must(joinDeviceReplies([], [each], new Set()).rows[0], 'the row');
      const yes = async (): Promise<boolean> => true;
      const view = await mount(
        <LedgerMessage
          onCancel={yes}
          onDismiss={() => undefined}
          onRetry={yes}
          record={record}
          write={async () => {}}
        />,
      );
      views.push(view);
      await interact(() => must(view.container.querySelector<HTMLElement>('[data-ledger-more]'), 'the menu').click());
      const keys = [...view.container.querySelectorAll<HTMLElement>('[role="menuitem"]')].map(
        item => item.dataset.menuKey,
      );
      expect(keys).toEqual(['copy']);
      await view.unmount();
      views.pop();
    }
  });

  test('before the card is there it says the item and what was said, never the text the ferret gets', async () => {
    const record = must(joinDeviceReplies([], [reply()], new Set()).rows[0], 'the row');
    const view = await mount(<LedgerMessage record={record} write={async () => {}} />);
    views.push(view);
    const quiet = must(view.container.querySelector('[data-quiet-reply]'), 'the quiet lines');
    expect(quiet.textContent).toBe('Which bed firstFerns · the front row');
    expect(view.container.textContent).not.toContain('The owner answered');
  });

  /** The half that holds the replies, driven by hand. */
  const provider = (first: readonly DeviceReply[]) => {
    const listeners = new Set<() => void>();
    const told: string[] = [];
    let entries = first;
    const hook: ConversationDeviceReplies = {
      subscribe: (_ferret, listener) => {
        listeners.add(listener);
        return () => void listeners.delete(listener);
      },
      entries: ferret => (ferret === 's' ? entries : []),
      confirm: (ferret, keys) => void told.push(`shown ${ferret} ${keys.join()}`),
      held: (ferret, keys) => void told.push(`held ${ferret} ${keys.join()}`),
    };
    const say = (next: readonly DeviceReply[]) => {
      entries = next;
      for (const listener of listeners) listener();
    };
    return { hook, say, told, listeners };
  };

  const draws: string[][] = [];
  function Rows({ rows, shown }: { readonly rows: readonly LedgerSendRecord[]; readonly shown: ReadonlySet<string> }) {
    draws.push(useDeviceReplies('d', 's', rows, shown).map(each => each.sendId));
    return null;
  }
  const NO_ROWS: readonly LedgerSendRecord[] = [];
  const NOT_SHOWN: ReadonlySet<string> = new Set();

  test('a press while the chat is open is drawn, and the half hears what became of the row', async () => {
    const half = provider([]);
    const provided = { [CONVERSATION_DEVICE_REPLIES_HOOK]: half.hook };
    draws.splice(0);
    const view = await mount(
      <WithAppHooks provided={provided}>
        <Rows rows={NO_ROWS} shown={NOT_SHOWN} />
      </WithAppHooks>,
    );
    views.push(view);
    await interact(() => half.say([reply()]));
    expect(draws.at(-1)).toEqual([ID]);
    await interact(() => half.say([reply({ phase: 'sent' })]));
    const rows = [DELIVERED];
    const shown = new Set([ID]);
    await view.render(
      <WithAppHooks provided={provided}>
        <Rows rows={rows} shown={shown} />
      </WithAppHooks>,
    );
    expect(draws.at(-1)).toEqual([ID]);
    expect(half.told).toContain('shown s req-1');
    await view.unmount();
    views.pop();
    expect(half.listeners.size).toBe(0);
  });

  test('with no provider (Agenda off), or one of another shape, the rows are the machine’s, untouched', async () => {
    for (const given of [{}, { [CONVERSATION_DEVICE_REPLIES_HOOK]: { entries: () => [reply()] } }]) {
      draws.splice(0);
      const rows = [machine()];
      views.push(
        await mount(
          <WithAppHooks provided={given}>
            <Rows rows={rows} shown={NOT_SHOWN} />
          </WithAppHooks>,
        ),
      );
      expect(draws.at(-1)).toEqual([ID]);
    }
    const narrows = CONVERSATION_APP_HOOKS[CONVERSATION_DEVICE_REPLIES_HOOK];
    expect([narrows(provider([]).hook), narrows({}), narrows(null)]).toEqual([true, false, false]);
  });
});
