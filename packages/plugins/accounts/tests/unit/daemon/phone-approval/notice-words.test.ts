import { describe, expect, it } from 'bun:test';
import { noticeWordFaults, StubAsksV2Store } from '@ferretry/core-asks/contract/v2/testing';
import type { AccessApi } from '@ferretry/plugin-access/contract';
import { AccessPhoneApprovalPush } from '../../../../daemon/adapters/phone-approval/push.ts';
import { PhoneApprovalService } from '../../../../daemon/lib/phone-approval/service.ts';
import { PhoneApprovalAsksAdapter } from '../../../../daemon/lib/sign-in-approval/asks.ts';
import { phoneWorld } from './world.ts';

/**
 * THE WORDS OF AN APPROVE-ON-PHONE CARD AND ITS PUSH, with the worst input: a ferret named with forty words, a known and an unknown
 * sign-in, a browser and a terminal. Every card the service raises goes through the real adapter over `StubAsksV2`, which checks the
 * words of every daemon raise; a push has only a title (at most 40 characters) and a body (at most 120).
 */

const LONG_NAME = 'a-very-long-callsign-that-keeps-going-and-going-for-a-whole-line';

describe('the cards PhoneApprovalService raises', () => {
  it('should be understandable for a known and an unknown sign-in, in a browser and in a terminal, for a long ferret name', async () => {
    for (const saved of [true, false]) {
      const w = await phoneWorld({ saved });
      expect(w.service).toBeInstanceOf(PhoneApprovalService);
      await w.raiseBrowser(LONG_NAME);
      await w.raiseTerminal(LONG_NAME);
      expect(w.cards.length).toBeGreaterThan(0);
      const store = new StubAsksV2Store();
      for (const [index, held] of w.cards.entries()) {
        const card = {
          ...held.card,
          approvalId: `pa_${String(index).padStart(24, '0')}`,
        } as unknown as Parameters<PhoneApprovalAsksAdapter['raise']>[1];
        const raised = await new PhoneApprovalAsksAdapter(store.view('accounts')).raise(held.ferret, card);
        expect(raised.ok).toBe(true);
      }
    }
  });
});

describe('the push of an approval', () => {
  it('should say a title of at most 40 characters and a body of at most 120, in plain words', async () => {
    const sent: { title: string; body: string }[] = [];
    const access = {
      current: () =>
        ({
          buzz: async (message: { title: string; body: string }) => {
            sent.push(message);
            return 1;
          },
          clear: async () => undefined,
        }) as unknown as AccessApi,
    };
    await new AccessPhoneApprovalPush(access as never).push(LONG_NAME, 'A1', { id: 'pa_1', secondsLeft: 60 });
    expect(sent).toHaveLength(1);
    const push = sent[0] as { title: string; body: string };
    expect(push.title.length).toBeLessThanOrEqual(40);
    expect(push.body.length).toBeLessThanOrEqual(120);
    expect(noticeWordFaults({ title: push.title, why: push.body })).toEqual([]);
  });
});
