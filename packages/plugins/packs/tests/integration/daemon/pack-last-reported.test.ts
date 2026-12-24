/**
 * "Last reported" in `GET /v1/ferrets/:ferretId/pack` over the daemon's own composition: real route, real table, Ferrets' and
 * Mailbox's in-memory stand-ins. A message a helper sent the ASKING ferret (the root, for the owner) shows beside its notes;
 * nobody sees text they could not already read.
 */
import { describe, expect, test } from 'bun:test';
import type { FerretId, Sitrep, SitrepLine } from '@ferretry/core-ferrets/contract';
import { FakeFerrets, ferretId } from '@ferretry/core-ferrets/contract/testing';
import { NO_DEVICE_GRANTS } from '@ferretry/core-gate/contract';
import {
  ferretStanding,
  governedDeviceStanding,
  ownerStanding,
  StandInAdmission,
} from '@ferretry/core-gate/contract/testing';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import { FakeMailbox } from '@ferretry/core-mailbox/contract/testing';
import type { CallStanding } from '@ferretry/kernel/contract';
import { testHost } from '@ferretry/kernel/testing';
import type { Instant } from '@ferretry/std';
import { PackTableSchema } from '../../../contract/index.ts';
import daemon from '../../../daemon/index.ts';

const iso = (minutesAgo: number): Instant => new Date(Date.now() - minutesAgo * 60_000).toISOString() as Instant;

/** Ferrets whose sitrep lines a test sets, as Board would add them. */
class LinedFerrets extends FakeFerrets {
  readonly lines = new Map<string, readonly SitrepLine[]>();
  override async sitrep(ferret: FerretId): Promise<Sitrep | undefined> {
    const found = await super.sitrep(ferret);
    return found === undefined ? undefined : { ...found, lines: this.lines.get(ferret) ?? [] };
  }
}

function pack() {
  const ferrets = new LinedFerrets();
  const base = { harness: 'claude-code', runner: 'tmux', folder: '/work', createdAt: iso(200) } as const;
  ferrets.add({ ...base, id: ferretId('lead'), name: 'lead', role: 'lead', state: 'working', stateAt: iso(1) });
  for (const name of ['tobi', 'odo'])
    ferrets.add({ ...base, id: ferretId(name), name, parent: ferretId('lead'), state: 'working', stateAt: iso(5) });
  ferrets.add({ ...base, id: ferretId('stranger'), name: 'stranger', state: 'working', stateAt: iso(5) });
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

/** A mailbox that counts the queues it is asked for. */
class CountingMailbox extends FakeMailbox {
  readonly asked: string[] = [];
  override async queue(ferret: FerretId) {
    this.asked.push(ferret);
    return await super.queue(ferret);
  }
}

async function open(who: () => CallStanding, ferrets: LinedFerrets, mailbox: CountingMailbox) {
  return await testHost({
    plugins: [daemon],
    gate: new StandInAdmission(who),
    fakes: { ferrets },
    uses: { mailbox },
  });
}

const lastOf = (body: unknown, id: string) => PackTableSchema.parse(body).rows.find(row => row.id === id)?.last;

describe('Last reported over the pack route', () => {
  test('shows the newer of a message the helper sent its lead and its own note, each with its own time, from ONE queue read', async () => {
    const ferrets = pack();
    ferrets.lines.set('tobi', [{ kind: 'note', text: 'a note', at: iso(10) }]);
    ferrets.lines.set('odo', [{ kind: 'note', text: 'odo note', at: iso(1) }]);
    const mailbox = new CountingMailbox();
    mailbox.seed(
      ferretId('lead'),
      queued('a', 20, { from: 'tobi' }),
      queued('b', 3, { from: 'tobi', text: 'the newest message' }),
      queued('c', 8, { from: 'odo', text: 'odo message' }),
      queued('w', 1, { sender: 'daemon', text: '2 messages are waiting to be typed' }),
    );
    const h = await open(ownerStanding, ferrets, mailbox);
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(response.status).toBe(200);
      expect(lastOf(response.json(), 'tobi')).toMatchObject({ source: 'message', text: 'the newest message' });
      expect(lastOf(response.json(), 'odo')).toMatchObject({ source: 'note', text: 'odo note' });
      expect(mailbox.asked).toEqual(['lead']);
    } finally {
      await h.stop();
    }
  });

  test('a message a helper sent somebody else, a waiting count and a cancelled message are not reported to the lead', async () => {
    const ferrets = pack();
    ferrets.lines.set('tobi', [{ kind: 'turn', text: '3 messages are waiting to be typed' }]);
    const mailbox = new CountingMailbox();
    mailbox.seed(ferretId('odo'), queued('x', 2, { from: 'tobi', text: 'to odo, not the lead' }));
    mailbox.seed(ferretId('lead'), queued('y', 1, { from: 'tobi', state: 'cancelled', text: 'never sent' }));
    const h = await open(ownerStanding, ferrets, mailbox);
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(response.status).toBe(200);
      expect(lastOf(response.json(), 'tobi')).toBeUndefined();
    } finally {
      await h.stop();
    }
  });

  test('a queue that cannot be read leaves the notes in place and the table whole', async () => {
    const ferrets = pack();
    ferrets.lines.set('tobi', [{ kind: 'note', text: 'still here', at: iso(4) }]);
    const mailbox = new CountingMailbox();
    mailbox.failure = new Error('the queue is unreadable');
    const h = await open(ownerStanding, ferrets, mailbox);
    try {
      const response = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(response.status).toBe(200);
      expect(lastOf(response.json(), 'tobi')).toMatchObject({ source: 'note', text: 'still here' });
    } finally {
      await h.stop();
    }
  });

  test('a ferret outside the lineage and a device that holds no fleet grant get no table and none of the words', async () => {
    const ferrets = pack();
    const mailbox = new CountingMailbox();
    mailbox.seed(ferretId('lead'), queued('a', 2, { from: 'tobi', text: 'PRIVATE WORDS' }));
    let standing: CallStanding = ferretStanding(ferretId('stranger'));
    const h = await open(() => standing, ferrets, mailbox);
    try {
      const outsider = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(outsider.status).toBe(403);
      expect(JSON.stringify(outsider.json())).not.toContain('PRIVATE');
      standing = governedDeviceStanding('phone', { grants: NO_DEVICE_GRANTS });
      const device = await h.request('GET', '/v1/ferrets/lead/pack');
      expect(device.status).toBeGreaterThanOrEqual(400);
      expect(JSON.stringify(device.json())).not.toContain('PRIVATE');
      expect(mailbox.asked).toEqual([]);
    } finally {
      await h.stop();
    }
  });
});
