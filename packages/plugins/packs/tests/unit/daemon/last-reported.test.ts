import { describe, it } from 'bun:test';
import type { FerretSummary, SitrepLine } from '@ferretry/core-ferrets/contract';
import type { QueuedMessage } from '@ferretry/core-mailbox/contract';
import type { Instant } from '@ferretry/std';
import should from 'should';
import { LAST_SENT_SCAN_MAX, type LastSent, lastSentBy } from '../../../daemon/lib/last-sent.ts';
import { readPackTable } from '../../../daemon/lib/table.ts';

const NOW = Date.parse('2026-10-22T12:00:00.000Z');
const at = (minutesAgo: number): Instant => new Date(NOW - minutesAgo * 60_000).toISOString() as Instant;

const helper = (id: string): FerretSummary => ({
  id: id as FerretSummary['id'],
  name: id,
  role: 'helper',
  harness: 'claude-code',
  runner: 'tmux',
  folder: '/work',
  state: 'working',
  createdAt: at(300),
  stateAt: at(1),
  parent: 'lead' as FerretSummary['id'],
});
const LEAD: FerretSummary = { ...helper('lead'), role: 'lead', parent: undefined as never };

const message = (id: string, from: string | undefined, minutesAgo: number, extra: Partial<QueuedMessage> = {}) =>
  ({
    v: 1,
    id,
    sender: from === undefined ? 'human' : 'agent',
    ...(from === undefined ? {} : { from }),
    text: `text of ${id}`,
    attachmentIds: [],
    enqueuedAt: at(minutesAgo),
    state: 'delivered',
    stateAt: at(minutesAgo),
    revision: 1,
    ...extra,
  }) as QueuedMessage;

const table = async (
  lines: Readonly<Record<string, readonly SitrepLine[]>>,
  sent: ReadonlyMap<string, LastSent>,
  redact: (texts: readonly string[]) => Promise<readonly string[]> = async texts => texts,
) =>
  await readPackTable({
    root: LEAD,
    ferrets: [LEAD, helper('w')],
    sitrep: async id => ({ lines: lines[id] ?? [], blockers: 0 }),
    sent: async () => sent,
    redact,
    nowMs: NOW,
  });

describe('lastSentBy', () => {
  it('should keep the newest message each member sent, and none for a member that sent none', () => {
    // Arrange
    const queue = [message('a', 'w', 30), message('b', 'w', 5), message('c', 'x', 9)];

    // Act
    const found = lastSentBy(queue, ['w', 'x', 'y']);

    // Assert
    should([...found.keys()].sort()).deepEqual(['w', 'x']);
    should(found.get('w')).deepEqual({ at: at(5), text: 'text of b' });
  });

  it('should not count what is not a member’s report to this ferret', () => {
    // Arrange: the owner, the daemon, a ferret outside the pack, a cancelled and a failed message.
    const queue = [
      message('owner', undefined, 1),
      message('daemon', 'w', 2, { sender: 'daemon' }),
      message('outside', 'stranger', 3),
      message('cancelled', 'w', 4, { state: 'cancelled' }),
      message('failed', 'w', 5, { state: 'failed' }),
      message('blank', 'w', 6, { text: '  ' }),
    ];

    // Act / Assert
    should(lastSentBy(queue, ['w']).size).equal(0);
  });

  it('should report a message that is still waiting to be typed: the member did send it', () => {
    should(lastSentBy([message('q', 'w', 2, { state: 'queued' })], ['w']).get('w')?.text).equal('text of q');
  });

  it('should look at no more than the newest LAST_SENT_SCAN_MAX messages', () => {
    // Arrange: the member's only message is older than the scan.
    const queue = [
      message('old', 'w', 500),
      ...Array.from({ length: LAST_SENT_SCAN_MAX }, (_, index) => message(`n${index}`, 'x', 1)),
    ];

    // Act / Assert
    should(lastSentBy(queue, ['w']).size).equal(0);
  });
});

describe('the pack table’s last reported line', () => {
  it('should show the newer of a message the helper sent and a note it wrote, each with its own time', async () => {
    // Arrange
    const note: SitrepLine = { kind: 'note', text: 'a note', at: at(10) };

    // Act
    const newerMessage = await table({ w: [note] }, new Map([['w', { at: at(2), text: 'a message' }]]));
    const newerNote = await table({ w: [note] }, new Map([['w', { at: at(20), text: 'a message' }]]));

    // Assert
    should(newerMessage.rows[0]?.last).deepEqual({ at: at(2), source: 'message', text: 'a message' });
    should(newerNote.rows[0]?.last).deepEqual({ at: at(10), source: 'note', text: 'a note' });
  });

  it('should show nothing for a helper whose only lines are waiting messages or an unanswered question', async () => {
    // Arrange: the daemon's lines, as Conversation writes them.
    const lines: SitrepLine[] = [
      { kind: 'turn', text: '2 messages are waiting to be typed' },
      { kind: 'turn', text: 'Waiting on your answer: which one?', at: at(1) },
      { kind: 'card', text: 'The task', ref: '&F1' },
    ];

    // Act
    const read = await table({ w: lines }, new Map());

    // Assert
    should(read.rows[0]?.last).be.undefined();
  });

  it('should mask a secret in a sent message before it is cut to a line', async () => {
    // Arrange: the secret starts at column 85, so the cut alone would keep part of it.
    const secret = 'sk-live-0123456789abcdefghijklmnopqrstuvwxyz';
    const text = `${'d'.repeat(85)}${secret} and more`;
    const seen: string[] = [];
    const redact = async (texts: readonly string[]): Promise<readonly string[]> => {
      seen.push(...texts);
      return texts.map(each => each.replaceAll(secret, '[secret]'));
    };

    // Act
    const read = await table({}, new Map([['w', { at: at(1), text }]]), redact);

    // Assert
    should(seen).deepEqual([text]);
    should(read.rows[0]?.last?.source).equal('message');
    should(read.rows[0]?.last?.text).containEql('[secret]');
    should(read.rows[0]?.last?.text).not.containEql(secret.slice(0, 8));
  });

  it('should still show a note when the message read fails', async () => {
    // Arrange
    const read = await readPackTable({
      root: LEAD,
      ferrets: [LEAD, helper('w')],
      sitrep: async () => ({ lines: [{ kind: 'note', text: 'a note', at: at(3) }], blockers: 0 }),
      sent: async () => {
        throw new Error('the queue could not be read');
      },
      redact: async texts => texts,
      nowMs: NOW,
    });

    // Assert
    should(read.rows[0]?.last).deepEqual({ at: at(3), source: 'note', text: 'a note' });
  });
});
