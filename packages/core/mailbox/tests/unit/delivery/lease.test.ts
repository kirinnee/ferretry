import { describe, it } from 'bun:test';
import should from 'should';
import {
  attemptsAllowed,
  DELIVERY_LEASE_MS,
  DELIVERY_RESENDS,
  defaultSendTrackerSettings,
  deadlineOf,
  sendFailureNotice,
} from '../../../contract/index.ts';
import type { LedgerRecord as SendRecord } from '../../../contract/index.ts';
import { at } from '../../support/instant.ts';

const ACCEPTED = at('2026-08-01T12:00:00.000Z');

function record(overrides: Partial<SendRecord> = {}): SendRecord {
  return {
    sendId: 'send-1',
    acceptedAt: ACCEPTED,
    acceptedTurn: 1,
    path: 'direct',
    message: 'ship it now please',
    messageComplete: true,
    matchText: 'ship it now please',
    fate: 'accepted',
    attempt: 1,
    attemptAt: ACCEPTED,
    ...overrides,
  };
}

describe('the delivery lease: one send, one resend, then back to the sender', () => {
  it('returns unknown or clipped text by id only and bounds complete text after masking', () => {
    const message = 'private preview words';
    const unknown = sendFailureNotice('hadi', record({ fate: 'timed_out', message, messageComplete: undefined }), 'fy');
    should(unknown).not.containEql(message);
    should(unknown).containEql('complete text is not verified');
    const large = sendFailureNotice('hadi', record({ fate: 'timed_out', message: 'x'.repeat(512 * 1024) }), 'fy');
    should(large).containEql('Shortened to 2,000 characters');
    should(large.split('Returned message:\n')[1]?.split('\n[Shortened')[0]?.length).equal(2_000);
    const unicode = sendFailureNotice(
      'hadi',
      record({ fate: 'timed_out', message: `${'x'.repeat(1999)}😀tail` }),
      'fy',
    );
    should(unicode).not.match(/[\uD800-\uDBFF]\n/u);
  });
  it('lets a person’s send and an agent’s try exactly once more, each attempt one lease long', () => {
    should(DELIVERY_RESENDS).equal(1);
    for (const senderKind of ['human', 'agent'] as const) {
      const sent = record({ senderKind });
      should(attemptsAllowed(sent, defaultSendTrackerSettings)).equal(1 + DELIVERY_RESENDS);
      const lease = DELIVERY_LEASE_MS[senderKind];
      should(deadlineOf(sent, defaultSendTrackerSettings)).equal(Date.parse(ACCEPTED) + lease);
      // The resend gets its own full lease, measured from the resend.
      should(deadlineOf(record({ senderKind, attempt: 2 }), defaultSendTrackerSettings)).equal(
        Date.parse(ACCEPTED) + lease,
      );
    }
  });

  it('caps legacy or injected schedules at one resend, and never resends a daemon notice', () => {
    const legacy = {
      ...defaultSendTrackerSettings,
      deadlinesMs: { ...defaultSendTrackerSettings.deadlinesMs, agent: [15_000, 15_000, 30_000, 15_000] },
    };
    should(attemptsAllowed(record({ senderKind: 'agent' }), legacy)).equal(2);
    should(attemptsAllowed(record({ senderKind: 'daemon' }), defaultSendTrackerSettings)).equal(1);
  });

  it('returns an unread message as “not read by X”, whichever way it was proven absent', () => {
    for (const unaccountedReason of ['not_delivered', 'composer_discarded', undefined] as const) {
      const notice = sendFailureNotice('hadi', record({ fate: 'timed_out', attempt: 2, unaccountedReason }), 'fy');
      should(notice).match(/^Ferretry returned your message to hadi \(send send-1\): not read by hadi\./);
      should(notice).match(/It was sent 2 time\(s\)/);
      should(notice).match(/Decide whether to send it again with `fy send hadi …`\./);
    }
    should(sendFailureNotice('hadi', record({ fate: 'timed_out' }), 'fy')).match(/sent 1 time\(s\)/);
  });

  it('returns the original words, including a file-backed message, only when proven absent', () => {
    const message = 'Keep `literal backticks` and $(words)\n\nOwner answered: yes.\n';
    const returned = sendFailureNotice(
      'hadi',
      record({
        fate: 'timed_out',
        unaccountedReason: 'not_delivered',
        message,
        path: 'turn-file',
        matchText: 'Read /state/turns/turn-004.md',
      }),
      'fy',
    );
    should(returned.endsWith(`\n\nReturned message:\n${message}`)).be.true();
    should(returned).not.match(/Read \/state\/turns/);
    const combined = sendFailureNotice(
      'hadi',
      record({
        fate: 'timed_out',
        message,
        batch: [
          { from: 'sender-1', queueId: 'q1' },
          { from: 'sender-2', queueId: 'q2' },
        ],
      }),
      'fy',
    );
    should(combined).match(/combined message is kept in the delivery ledger/);
    should(combined).not.containEql(message);
    // The ferret ended, or nothing could be proven: that is not the recipient ignoring it.
    should(sendFailureNotice('hadi', record({ fate: 'timed_out', unaccountedReason: 'ferret_ended' }), 'fy')).not.match(
      /not read by/,
    );
    should(sendFailureNotice('hadi', record({ fate: 'unaccounted', unaccountedReason: 'timeout' }), 'fy')).not.match(
      /not read by/,
    );
  });
});
