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
    matchText: 'ship it now please',
    fate: 'accepted',
    attempt: 1,
    attemptAt: ACCEPTED,
    ...overrides,
  };
}

describe('the delivery lease: one send, one resend, then back to the sender', () => {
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

  it('never resends a daemon notice, which nothing retries', () => {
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

  it('does not call a message “not read” when the lease ended on something else', () => {
    // The ferret ended, or nothing could be proven: that is not the recipient ignoring it.
    should(sendFailureNotice('hadi', record({ fate: 'timed_out', unaccountedReason: 'ferret_ended' }), 'fy')).not.match(
      /not read by/,
    );
    should(sendFailureNotice('hadi', record({ fate: 'unaccounted', unaccountedReason: 'timeout' }), 'fy')).not.match(
      /not read by/,
    );
  });
});
