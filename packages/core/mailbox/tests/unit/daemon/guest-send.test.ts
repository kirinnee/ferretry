/** A guest's send, from the route's hand to the ledger row: at each step the question "did the owner write it" is answered no. */
import { describe, expect, test } from 'bun:test';
import type { QueuedMessage } from '../../../contract/index.ts';
import { typingSenderOf } from '../../../contract/lib/queue/delivery.ts';
import { typedRequestOf } from '../../../daemon/adapters/send-path-delivery.ts';
import { sendAcceptance } from '../../../daemon/lib/attempts/acceptance.ts';
import { daemonVoice, ferretryAuthor } from '../../../daemon/lib/ferretry-author.ts';
import { guestSend, refuseGuestCommand } from '../../../daemon/lib/guest-send.ts';
import { mayReviveFor, stoppedRefusal } from '../../../daemon/lib/passive-lead.ts';
import { at } from '../../support/instant.ts';

const GUEST = { kind: 'ferretry', feature: 'Guest', name: 'Anna’s phone' };
const AT = at('2026-08-01T12:00:00.000Z');
const said = guestSend({ sendId: 's1', message: 'hello', guest: { device: 'Anna’s phone' } });

describe('a guest’s send', () => {
  test('takes the framed words and nothing else a caller may ask for', () => {
    const asked = {
      sendId: 's1',
      message: 'hello',
      now: true,
      label: 'blocker',
      replyExpected: true,
      senderSessionId: 'lead',
    };
    expect(guestSend({ ...asked, guest: { device: 'Anna’s phone' } })).toEqual({
      sendId: 's1',
      message: '[message from a guest, Anna’s phone — not from the owner]\n> hello',
      origin: { kind: 'agent' },
      guest: true,
      by: GUEST,
    } as never);
  });

  test('is recorded as Ferretry’s lane with the device’s name, never as a person’s', () => {
    const row = sendAcceptance(said, said.message, undefined, { path: 'direct' } as never, AT);
    expect(row).toMatchObject({ senderKind: 'daemon', by: GUEST });
    expect(row).not.toHaveProperty('from');
    expect(ferretryAuthor(said)).toEqual(GUEST as never);
    expect(daemonVoice(said)).toBe(true);
    // It waits while the owner types, as everything does that is not theirs.
    expect(typingSenderOf(said)).toBe('daemon');
  });

  test('starts no stopped ferret, now or after it waited, and says so', () => {
    expect(mayReviveFor(said, true)).toBe(false);
    expect(mayReviveFor({ ...said, origin: { kind: 'person' } }, true)).toBe(false);
    expect(stoppedRefusal(said, 'f1', 'fy')).toBe(
      'the ferret is stopped and a guest’s message never revives it, so nothing was typed',
    );
  });

  test('comes out of the queue as the same guest’s, alone', () => {
    const waiting: QueuedMessage = {
      v: 1,
      id: 's1',
      sender: 'daemon',
      by: GUEST as never,
      text: said.message,
      attachmentIds: [],
      enqueuedAt: AT,
      state: 'queued',
      stateAt: AT,
      revision: 1,
    };
    expect(typedRequestOf({ sendId: 's1', members: [waiting] })).toMatchObject({
      message: said.message,
      guest: true,
      by: GUEST,
      origin: { kind: 'agent' },
    });
    expect(typedRequestOf({ sendId: 's1', members: [waiting] })).not.toHaveProperty('notice');
  });

  test('a command to the agent is refused in words, and a message is not', () => {
    expect(() => refuseGuestCommand('/model opus')).toThrow('A guest cannot send a command to the agent');
    expect(() => refuseGuestCommand('what is in /etc?')).not.toThrow();
  });
});
