import { describe, it } from 'bun:test';
import should from 'should';
import { Outbox } from '../../../../daemon/lib/held-pipes/outbox.ts';

const limits = { maxBytes: 100, maxMessages: 3, maxMessageBytes: 60 };

describe('Outbox', () => {
  it('should refuse invalid acknowledgements and retain in-doubt reservations', () => {
    const outbox = new Outbox(limits);
    outbox.offer(20);
    outbox.doubt();
    should(outbox.pendingBytes).equal(20);
    should(() => outbox.drain(21)).throw(/invalid/u);
    should(() => outbox.drain(-1)).throw(/invalid/u);
    outbox.drain(20);
    outbox.drain(0);
    should(outbox.pendingMessages).equal(0);
  });
  it('should keep undrained bytes reserved and release only bytes the writer confirms', () => {
    const outbox = new Outbox(limits);
    outbox.offer(60);
    outbox.offer(40);
    const draining = outbox;
    draining.drain(10);
    should(outbox.pendingBytes).equal(90);
    should(outbox.offer(11)).equal('busy');
    should(outbox.pendingMessages).equal(2);
    draining.drain(50);
    should(outbox.pendingBytes).equal(40);
    should(outbox.pendingMessages).equal(1);
  });
  it('should accept messages until the bound, then refuse busy without waiting', () => {
    const outbox = new Outbox(limits);

    should(outbox.offer(50)).equal('accepted');
    should(outbox.offer(50)).equal('accepted');
    should(outbox.offer(1)).equal('busy');
    should(outbox.pendingBytes).equal(100);
    should(outbox.pendingMessages).equal(2);
  });

  it('should refuse by message count as well as by bytes', () => {
    const outbox = new Outbox(limits);
    outbox.offer(1);
    outbox.offer(1);
    outbox.offer(1);

    should(outbox.offer(1)).equal('busy');
  });

  it('should refuse a message over the largest whole, and count nothing for it', () => {
    const outbox = new Outbox(limits);

    should(outbox.offer(61)).equal('too-large');
    should(outbox.pendingBytes).equal(0);
  });

  it('should release fully drained messages and take messages again', () => {
    const outbox = new Outbox(limits);
    outbox.offer(60);
    outbox.offer(40);
    should(outbox.offer(1)).equal('busy');

    outbox.drain(100);

    should(outbox.offer(60)).equal('accepted');
    should(outbox.pendingMessages).equal(1);
  });
});
