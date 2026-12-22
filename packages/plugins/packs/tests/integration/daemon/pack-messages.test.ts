/**
 * `GET /v1/ferrets/:ferretId/pack/messages` over the daemon's own composition: real route, real pack tree, Ferrets' and
 * Mailbox's in-memory stand-ins. The answer names who wrote to whom and whether it arrived, and never carries the words.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import type { QueuedMessage, SendRecord } from '@ferretry/core-mailbox/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import { testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { PackMessagesSchema } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';

const iso = (minutesAgo: number): Instant => new Date(Date.now() - minutesAgo * 60_000).toISOString() as Instant;

function pack(endedHoursAgo?: number) {
  const ferrets = new FakeFerrets();
  const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(200) } as const;
  ferrets.add({ ...base, id: ferretId('lead'), name: 'lead', role: 'lead', state: 'working', stateAt: iso(1) });
  for (const name of ['tobi', 'odo'])
    ferrets.add({ ...base, id: ferretId(name), name, parent: ferretId('lead'), state: 'working', stateAt: iso(5) });
  if (endedHoursAgo !== undefined)
    ferrets.add({
      ...base,
      id: ferretId('old'),
      name: 'old',
      parent: ferretId('lead'),
      state: 'stopped',
      stateAt: iso(endedHoursAgo * 60),
    });
  return ferrets;
}

const queued = (id: string, minutesAgo: number, extra: Partial<QueuedMessage>): QueuedMessage =>
  ({
    v: 1,
    id,
    sender: 'agent',
    text: 'PRIVATE WORDS',
    attachmentIds: [],
    enqueuedAt: iso(minutesAgo),
    state: 'delivered',
    stateAt: iso(minutesAgo),
    revision: 1,
    ...extra,
  }) as QueuedMessage;

/** A mailbox whose ledgers a test can fill. */
class LedgerMailbox extends FakeMailbox {
  readonly ledgers = new Map<string, SendRecord[]>();
  reads = 0;
  override async sends(ferret = '' as FerretId) {
    this.reads += 1;
    if (this.failure !== undefined) throw this.failure;
    return { sends: [...(this.ledgers.get(ferret) ?? [])] } as never;
  }
}

describe('the pack messages route', () => {
  test('lists who wrote to whom, siblings included, newest first, with no words', async () => {
    const mailbox = new LedgerMailbox();
    mailbox.seed(
      ferretId('tobi'),
      queued('a', 30, { from: 'lead', fromName: 'lead' }),
      queued('b', 10, { from: 'odo', fromName: 'odo', state: 'queued' }),
    );
    mailbox.seed(
      ferretId('lead'),
      queued('c', 20, { from: 'tobi', state: 'failed' }),
      queued('n', 5, { sender: 'daemon' }),
    );
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { mailbox } });
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack/messages');
      expect(response.status).toBe(200);
      const read = PackMessagesSchema.parse(response.json());
      expect(read.members.map(member => member.name)).toEqual(['lead', 'odo', 'tobi']);
      expect(
        read.messages.map(m => [m.from.kind === 'ferret' ? m.from.name : m.from.kind, m.to.name, m.outcome]),
      ).toEqual([
        ['odo', 'tobi', 'waiting'],
        ['tobi', 'lead', 'not-delivered'],
        ['lead', 'tobi', 'delivered'],
      ]);
      expect(read.ferretryTotal).toBe(1);
      expect(JSON.stringify(response.json())).not.toContain('PRIVATE');
      const withNotices = PackMessagesSchema.parse(
        (await h.request('GET', '/v1/ferrets/lead/pack/messages', { query: { ferretry: '1' } })).json(),
      );
      expect(withNotices.messages.map(m => m.from.kind)).toContain('ferretry');
      expect(withNotices.ferretryTotal).toBe(0);
    } finally {
      await h.stop();
    }
  });

  test('a helper that ended three hours ago is still in the pack: what it wrote is drawn under its name and what was sent to it is read', async () => {
    const mailbox = new LedgerMailbox();
    mailbox.seed(ferretId('lead'), queued('a', 200, { from: 'old', fromName: 'old' }));
    mailbox.seed(ferretId('old'), queued('b', 210, { from: 'lead', fromName: 'lead' }));
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack(3) }, uses: { mailbox } });
    try {
      const read = PackMessagesSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/messages')).json());
      expect(read.members.map(member => member.name)).toContain('old');
      expect(read.fromOutsideTotal).toBe(0);
      expect(read.notRead).toBe(0);
      expect(read.messages.map(m => [m.from.kind === 'ferret' ? m.from.name : m.from.kind, m.to.name])).toEqual([
        ['old', 'lead'],
        ['lead', 'old'],
      ]);
    } finally {
      await h.stop();
    }
  });

  test('past the member cap the live ferrets are read first, the rest are counted, and every ferret still names its messages', async () => {
    const ferrets = pack();
    const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(200) } as const;
    for (let n = 0; n < 70; n += 1)
      ferrets.add({
        ...base,
        id: ferretId(`h${n}`),
        name: `h${n}`,
        parent: ferretId('lead'),
        state: n < 62 ? 'working' : 'stopped',
        stateAt: iso(1),
      });
    const mailbox = new LedgerMailbox();
    mailbox.seed(ferretId('lead'), queued('late', 2, { from: 'h69' }));
    const h = await testHost({ plugins: [daemon], fakes: { ferrets }, uses: { mailbox } });
    try {
      const read = PackMessagesSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/messages')).json());
      expect(mailbox.reads).toBe(64);
      expect(read.notRead).toBe(3 + 70 - 64);
      expect(read.members).toHaveLength(73);
      expect(read.fromOutsideTotal).toBe(0);
      expect(read.messages.map(m => (m.from.kind === 'ferret' ? m.from.name : m.from.kind))).toEqual(['h69']);
    } finally {
      await h.stop();
    }
  });

  test('past the cap the ones that ended LONGEST AGO are left out, whatever their names: the newest-ended with the last name is read', async () => {
    const ferrets = pack();
    const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(5000) } as const;
    // 70 helpers, all ended: a0 ended longest ago, then a1, …; 'zz' (the LAST name) ended five minutes ago.
    for (let n = 0; n < 70; n += 1)
      ferrets.add({
        ...base,
        id: ferretId(`a${n}`),
        name: `a${n}`,
        parent: ferretId('lead'),
        state: 'stopped',
        stateAt: iso(4000 - n * 10),
      });
    ferrets.add({
      ...base,
      id: ferretId('zz'),
      name: 'zz',
      parent: ferretId('lead'),
      state: 'stopped',
      stateAt: iso(5),
    });
    const mailbox = new LedgerMailbox();
    mailbox.seed(ferretId('zz'), queued('to-zz', 6, { from: 'lead' }));
    mailbox.seed(ferretId('a0'), queued('to-a0', 7, { from: 'lead' }));
    mailbox.seed(ferretId('a69'), queued('to-a69', 8, { from: 'lead' }));
    const h = await testHost({ plugins: [daemon], fakes: { ferrets }, uses: { mailbox } });
    try {
      // The ended window of the table (2 h) is not what decides: all of these are in the lineage.
      const read = PackMessagesSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/messages')).json());
      expect(mailbox.reads).toBe(64);
      const toNames = read.messages.map(m => m.to.name);
      expect(toNames).toContain('zz');
      expect(toNames).toContain('a69');
      expect(toNames).not.toContain('a0');
      expect(read.notRead).toBe(3 + 71 - 64);
    } finally {
      await h.stop();
    }
  });

  test('honours limit and keeps the whole count', async () => {
    const mailbox = new LedgerMailbox();
    mailbox.seed(ferretId('tobi'), ...[1, 2, 3, 4].map(n => queued(`m${n}`, n, { from: 'lead' })));
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { mailbox } });
    try {
      const read = PackMessagesSchema.parse(
        (await h.request('GET', '/v1/ferrets/lead/pack/messages', { query: { limit: '2' } })).json(),
      );
      expect(read.messages).toHaveLength(2);
      expect(read.total).toBe(4);
    } finally {
      await h.stop();
    }
  });

  test('two viewers at once share one read of every member’s stores', async () => {
    const mailbox = new LedgerMailbox();
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { mailbox } });
    try {
      await Promise.all([
        h.request('GET', '/v1/ferrets/lead/pack/messages'),
        h.request('GET', '/v1/ferrets/lead/pack/messages'),
      ]);
      expect(mailbox.reads).toBe(3);
    } finally {
      await h.stop();
    }
  });

  test('with Mailbox off every member is counted unreadable and the answer still arrives', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: {} });
    try {
      const read = PackMessagesSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/messages')).json());
      expect(read.messages).toEqual([]);
      expect(read.unreadable).toBe(3);
    } finally {
      await h.stop();
    }
  });

  test('a store that will not open is counted, not fatal', async () => {
    const mailbox = new LedgerMailbox();
    mailbox.failure = new Error('disk');
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: { mailbox } });
    try {
      const read = PackMessagesSchema.parse((await h.request('GET', '/v1/ferrets/lead/pack/messages')).json());
      expect(read.unreadable).toBe(3);
    } finally {
      await h.stop();
    }
  });

  test('an unknown ferret has no messages', async () => {
    const h = await testHost({ plugins: [daemon], fakes: { ferrets: pack() }, uses: {} });
    try {
      expect((await h.request('GET', '/v1/ferrets/nobody/pack/messages')).status).toBe(404);
    } finally {
      await h.stop();
    }
  });
});
