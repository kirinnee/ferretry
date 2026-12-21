import { describe, it } from 'bun:test';
import should from 'should';
import {
  burstDelivery,
  combinedDelivery,
  deliveryText,
  peerEnvelopePreamble,
} from '../../../contract/peer-messages.ts';

const loge = { name: 'loge', sessionId: 'session-2', kind: 'message', label: 'action' } as const;
const avary = { name: 'avary', sessionId: 'session-3', kind: 'question', label: 'blocker' } as const;

describe('the text of a burst that includes the owner’s own messages', () => {
  it('joins the owner’s messages in order with a blank line, and no banner for a person', () => {
    should(burstDelivery([{ body: 'first' }, { body: 'second' }, { body: 'third' }], 'fy')).equal(
      'first\n\nsecond\n\nthird',
    );
  });

  it('keeps each ferret message’s own one-line banner verbatim, in the order the messages arrived', () => {
    const text = burstDelivery(
      [{ sender: loge, body: 'status?' }, { body: 'and this' }, { sender: avary, body: 'ok' }],
      'fy',
    );

    should(text).equal(
      `${peerEnvelopePreamble({ ...loge, clientName: 'fy' })}status?\n\nand this\n\n${peerEnvelopePreamble({ ...avary, clientName: 'fy' })}ok`,
    );
    should(text.indexOf('status?')).be.below(text.indexOf('and this'));
    should(text.indexOf('and this')).be.below(text.indexOf('avary'));
  });

  it('is the combined turn, untouched, when every part is a ferret’s', () => {
    const parts = [
      { sender: loge, body: 'one' },
      { sender: avary, body: 'two' },
    ];

    should(deliveryText(parts, 'fy')).equal(combinedDelivery(parts, 'fy'));
  });

  it('is the burst, when any part is the owner’s', () => {
    const parts = [{ sender: loge, body: 'one' }, { body: 'two' }];

    should(deliveryText(parts, 'fy')).equal(burstDelivery(parts, 'fy'));
  });
});
