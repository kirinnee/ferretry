import { describe, expect, test } from 'bun:test';
import { type LedgerRecord, sendArrivedNotice, sendFailureNotice } from '@ferretry/core-mailbox/contract';

/**
 * What a sender is told when a send it made could not be proven: one sentence per way the proof went missing, each
 * saying whether sending it again is safe. The Mailbox's own tests pin the wording; these run it from the tracker's side.
 */
const record = (over: Partial<LedgerRecord>): LedgerRecord =>
  ({ sendId: 's1', fate: 'unaccounted', ...over }) as LedgerRecord;

describe('the notice for a send that could not be proven', () => {
  test('a send typed with no transcript to prove it says it most likely arrived, and to restart the recipient’s CLI', () => {
    expect(sendFailureNotice('hadi', record({ unaccountedReason: 'transcript_unbound' }), 'fy')).toMatch(
      /Do not send it again — it most likely arrived.*restart hadi’s CLI/su,
    );
  });

  test('a send a revive handed over as the first turn says it most likely landed', () => {
    expect(sendFailureNotice('hadi', record({ unaccountedReason: 'revive_unconfirmed' }), 'fy')).toMatch(
      /first turn of its relaunch.*do not send it again unless hadi stays silent/su,
    );
  });

  test('a send that arrived after all says so first, and not to send it again', () => {
    expect(sendArrivedNotice('hadi', record({ fate: 'delivered' }))).toMatch(
      /^Your message to hadi \(send s1\) did arrive.*Do not send it again/su,
    );
  });

  test('an unconfirmed send may have landed twice over; a send never delivered names its attempts', () => {
    expect(sendFailureNotice('hadi', record({ unaccountedReason: 'transcript_unreadable' }), 'fy')).toMatch(
      /may still have landed.*twice.*`fy send hadi …`/su,
    );
    expect(sendFailureNotice('hadi', record({ fate: 'timed_out', attempt: 2 }), 'fy')).toMatch(
      /not read by hadi.*sent 2 time\(s\)/u,
    );
    expect(sendFailureNotice('hadi', record({ fate: 'timed_out', unaccountedReason: 'ferret_ended' }), 'fy')).toMatch(
      /\(ferret ended\) after 1 attempt\(s\)/u,
    );
  });
  test('a returned send gives back its own verified words, cut at 2,000 characters without splitting a pair', () => {
    const message = `${'a'.repeat(1_999)}😀 and more`;
    const notice = sendFailureNotice(
      'hadi',
      record({ fate: 'timed_out', unaccountedReason: 'not_delivered', messageComplete: true, message }),
      'fy',
    );
    expect(notice).toContain(
      `Returned message:\n${'a'.repeat(1_999)}\n[Shortened to 2,000 characters; the original is kept.]`,
    );
    expect(
      sendFailureNotice('hadi', record({ fate: 'timed_out', messageComplete: true, message: 'short' }), 'fy'),
    ).toMatch(/Returned message:\nshort$/u);
  });

  test('a returned send that was one of several sent together never repeats the others’ words', () => {
    const notice = sendFailureNotice(
      'hadi',
      record({
        fate: 'timed_out',
        message: 'peer words',
        batch: [
          { queueId: 'q1', from: 'nima' },
          { queueId: 'q2', from: 'jace' },
        ],
      } as Partial<LedgerRecord>),
      'fy',
    );
    expect(notice).toContain('one of several messages sent together to hadi');
    expect(notice).not.toContain('peer words');
  });
});
