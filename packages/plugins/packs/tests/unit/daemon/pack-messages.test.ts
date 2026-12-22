import { describe, it } from 'bun:test';
import type { QueuedMessage, SendRecord } from '@ferretry/core-mailbox/contract';
import should from 'should';
import { PackMessagesSchema } from '../../../contract/index.ts';
import { buildPackMessages, type MemberMail, messagesLimit, reduceMail } from '../../../daemon/lib/pack-messages.ts';

const NOW = Date.parse('2026-12-22T12:00:00.000Z');
const at = (minutesAgo: number): string => new Date(NOW - minutesAgo * 60_000).toISOString();
const ROOT = { id: 'lead', name: 'lead' };

const queued = (id: string, minutesAgo: number, extra: Partial<QueuedMessage> = {}): QueuedMessage =>
  ({
    v: 1,
    id,
    sender: 'agent',
    text: 'SECRET WORDS the diagram must never carry',
    attachmentIds: [],
    enqueuedAt: at(minutesAgo),
    state: 'delivered',
    stateAt: at(minutesAgo),
    revision: 1,
    ...extra,
  }) as QueuedMessage;

const sent = (sendId: string, minutesAgo: number, extra: Partial<SendRecord> = {}): SendRecord =>
  ({
    sendId,
    acceptedAt: at(minutesAgo),
    acceptedTurn: 1,
    path: 'direct',
    message: 'SECRET WORDS',
    fate: 'delivered',
    ...extra,
  }) as SendRecord;

const mail = (id: string, queue: readonly QueuedMessage[] = [], sends: readonly SendRecord[] = []): MemberMail => ({
  id,
  name: id,
  ...reduceMail(queue, sends),
});
/** A member whose stores would not open. */
const unread = (id: string): MemberMail => ({ id, name: id, ...reduceMail(undefined, undefined) });
const build = (
  members: readonly MemberMail[],
  over: Partial<Parameters<typeof buildPackMessages>[3]> = {},
  lineage: readonly { id: string; name: string }[] = members.map(({ id, name }) => ({ id, name })),
) => buildPackMessages(ROOT, lineage, members, { limit: 50, includeFerretry: false, notRead: 0, nowMs: NOW, ...over });

describe('messagesLimit', () => {
  it('should default, clamp and ignore junk', () => {
    should(messagesLimit(undefined)).equal(200);
    should(messagesLimit('abc')).equal(200);
    should(messagesLimit('0')).equal(200);
    should(messagesLimit('7')).equal(7);
    should(messagesLimit('99999')).equal(500);
  });
});

describe('buildPackMessages', () => {
  it('should name sender, receiver and time, newest first, and carry no text', () => {
    const out = build([
      mail('lead', [queued('m1', 30, { from: 'tobi', fromName: 'tobi' })]),
      mail('tobi', [queued('m2', 10, { from: 'lead' })]),
    ]);
    PackMessagesSchema.parse(out);
    should(out.messages.map(m => [m.from, m.to.id])).eql([
      [{ kind: 'ferret', id: 'lead', name: 'lead' }, 'tobi'],
      [{ kind: 'ferret', id: 'tobi', name: 'tobi' }, 'lead'],
    ]);
    should(JSON.stringify(out)).not.containEql('SECRET');
  });
  it('should carry a message between siblings like any other', () => {
    const out = build([mail('lead'), mail('tobi', [queued('s', 5, { from: 'odo' })]), mail('odo')]);
    should(out.messages).have.length(1);
    should(out.messages[0]?.from).eql({ kind: 'ferret', id: 'odo', name: 'odo' });
    should(out.messages[0]?.to.id).equal('tobi');
  });
  it('should draw a person as the owner and keep Ferretry’s notices out unless asked', () => {
    const members = [
      mail('lead', [
        queued('h', 9, { sender: 'human' }),
        queued('d', 8, { sender: 'daemon', by: { kind: 'feature', feature: 'Warden' } as never }),
      ]),
    ];
    const plain = build(members);
    should(plain.messages.map(m => m.from.kind)).eql(['owner']);
    should(plain.ferretryTotal).equal(1);
    const all = build(members, { includeFerretry: true });
    should(all.messages.map(m => m.from.kind)).eql(['ferretry', 'owner']);
    should(all.ferretryTotal).equal(0);
  });
  it('should count, not draw, a message from a ferret outside the pack', () => {
    const out = build([mail('lead', [queued('x', 3, { from: 'stranger' })])]);
    should(out.messages).have.length(0);
    should(out.fromOutsideTotal).equal(1);
  });
  it('should map the queue’s states and the ledger’s fates to four words', () => {
    const states = ['queued', 'typing', 'delivered', 'read', 'unconfirmed', 'cancelled', 'failed'] as const;
    const out = build(
      [
        mail(
          'lead',
          states.map((state, i) => queued(state, i + 1, { state, from: 'tobi' })),
        ),
        mail('tobi'),
      ],
      {
        limit: 20,
      },
    );
    const byId = new Map(out.messages.map(m => [m.id.split('/')[1], m.outcome]));
    should([...byId]).eql([
      ['queued', 'waiting'],
      ['typing', 'waiting'],
      ['delivered', 'delivered'],
      ['read', 'delivered'],
      ['unconfirmed', 'unsure'],
      ['cancelled', 'not-delivered'],
      ['failed', 'not-delivered'],
    ]);
    const fates = ['accepted', 'queued', 'unaccounted', 'timed_out', 'cancelled'] as const;
    const ledger = build([
      mail(
        'lead',
        [],
        [
          ...fates.map((fate, i) => sent(fate, i + 1, { fate, from: 'tobi', senderKind: 'agent' })),
          sent('withdrawn', 6, { fate: 'accepted', withdrawn: true, from: 'tobi', senderKind: 'agent' }),
        ],
      ),
      mail('tobi'),
    ]);
    should(ledger.messages.map(m => m.outcome)).eql([
      'waiting',
      'waiting',
      'unsure',
      'not-delivered',
      'not-delivered',
      'not-delivered',
    ]);
  });
  it('should count a combined delivery’s second sender from the queue, and a ledger row the queue already has only once', () => {
    const out = build([
      mail(
        'lead',
        [queued('a', 5, { from: 'tobi' }), queued('b', 4, { from: 'odo', deliveredAs: 'a' })],
        [sent('a', 4, { from: 'tobi', senderKind: 'agent' })],
      ),
      mail('tobi'),
      mail('odo'),
    ]);
    should(out.messages.map(m => (m.from.kind === 'ferret' ? m.from.id : m.from.kind))).eql(['odo', 'tobi']);
  });
  it('should add a ledger-only send the queue lacks', () => {
    const out = build([mail('lead', [], [sent('direct', 2)])]);
    should(out.messages.map(m => m.from.kind)).eql(['owner']);
  });
  it('should count a member whose stores could not be read, and cut to the limit with the total', () => {
    const out = build(
      [
        mail(
          'lead',
          [1, 2, 3].map(n => queued(`m${n}`, n, { from: 'tobi' })),
        ),
        unread('tobi'),
      ],
      { limit: 2, notRead: 4 },
    );
    should(out.total).equal(3);
    should(out.messages).have.length(2);
    should(out.unreadable).equal(1);
    should(out.notRead).equal(4);
    should(out.members.map(m => m.id)).eql(['lead', 'tobi']);
  });
});

describe('the whole lineage names the senders', () => {
  it('should draw what a helper that ended long ago wrote, under its name, and not call it outside', () => {
    // 'odo' ended three hours ago: it is in the lineage but its stores were not read.
    const lineage = [
      { id: 'lead', name: 'lead' },
      { id: 'tobi', name: 'tobi' },
      { id: 'odo', name: 'odo' },
    ];
    const out = build([mail('lead', [queued('x', 30, { from: 'odo' })]), mail('tobi')], { notRead: 1 }, lineage);
    should(out.fromOutsideTotal).equal(0);
    should(out.messages.map(m => (m.from.kind === 'ferret' ? m.from.name : m.from.kind))).eql(['odo']);
    should(out.members.map(m => m.id)).eql(['lead', 'tobi', 'odo']);
    should(out.notRead).equal(1);
  });
  it('should count a sender the lineage does not list as outside, and nothing else', () => {
    const out = build([mail('lead', [queued('x', 3, { from: 'archived-one' })])]);
    should(out.fromOutsideTotal).equal(1);
  });
});

describe('reduceMail', () => {
  it('should keep id, time, sender and outcome and no word anyone wrote', () => {
    const { rows } = reduceMail([queued('a', 5, { from: 'tobi' })], [sent('b', 4)]);
    should(JSON.stringify(rows)).not.containEql('SECRET');
    should(rows.map(row => Object.keys(row).sort())).eql(
      rows.map(() => ['at', 'feature', 'from', 'id', 'kind', 'outcome']),
    );
  });
  it('should say a store that would not open, keeping what the other gave', () => {
    const { rows, unreadable } = reduceMail([queued('a', 5, { from: 'tobi' })], undefined);
    should(unreadable).equal(true);
    should(rows).have.length(1);
  });
});
