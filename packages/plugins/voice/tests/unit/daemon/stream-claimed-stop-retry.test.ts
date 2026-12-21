import { describe, expect, test } from 'bun:test';
import { err, ok } from '@ferretry/std';
import { encodeClaimFrame, encodeInterruptedFrame } from '../../../contract/index.ts';
import { conversationSend } from '../../../daemon/lib/stream/conversation-send.ts';
import type { SendOptions } from '../../../daemon/lib/stream/send-now.ts';
import { busyFerret } from '../../support/daemon/busy-ferret.ts';
import { CALLER, chat, FakeEmbedder, rig, spoken, turn } from '../../support/daemon/speaker-rig.ts';
import { page } from '../../support/daemon/tv-turn.ts';

/**
 * THE RETRY OF A CLAIMED STOP (speaker-lock review round 1, P2-3). His dropped bare "Stop." is claimed with "That was me" and goes as
 * a send-now through the turn's one claim. The claim is taken BEFORE the Mailbox answers, and a refusal can come before it pressed
 * stop (a hold, a gone runner): the work still runs, so the claim is the turn's again and the retry is still a send-now, ONE
 * interrupt. A refusal AFTER the press (or a page interrupt already acknowledged) keeps the claim: the retry goes plain, so the
 * replacement work is never stopped twice.
 */

const scoring = (score: number): Float32Array => Float32Array.of(score, Math.sqrt(1 - score * score), 0, 0);

const droppedStop = async (refuseFirst?: 'before stop' | 'after stop') => {
  const ferret = busyFerret();
  const fake = new FakeEmbedder();
  const attempts: Array<SendOptions | undefined> = [];
  let claiming = false;
  const r = await rig({
    speaker: fake,
    reply: spoken().reply,
    words: () => 'Stop.',
    send: async (message, sendId, options) => {
      if (claiming) {
        attempts.push(options);
        if (refuseFirst !== undefined && attempts.length === 1) {
          if (refuseFirst === 'after stop') ferret.interrupt();
          return {
            ok: false,
            code: 'send_refused',
            ...(refuseFirst === 'before stop' ? { beforeStop: true as const } : {}),
          };
        }
      }
      return conversationSend(ferret.conversation)('ferret', message, sendId, options);
    },
  });
  r.start({ ...chat, speaker: 'on', reply: 'machine' });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  expect(r.snapshot().speaker?.lock).toBe('locked');
  await r.talk(16_000);
  ferret.work();
  const d = page(r, true, {
    interrupt: n => {
      ferret.interrupt();
      r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: n }));
    },
  });
  fake.voice = scoring(0.36);
  for (let at = 0; at < 600; at += 200) {
    await r.talk(200, true);
    d.pump();
  }
  for (let at = 0; at < 2_000; at += 200) {
    await r.talk(200, false);
    d.pump();
  }
  const dropped = r.snapshot().last;
  claiming = true;
  return { ferret, r, d, dropped, attempts };
};

describe('"That was me" on his dropped bare stop, retried after a refusal', () => {
  test('a refusal before the Mailbox pressed stop: the retry still stops the active work, once', async () => {
    const { ferret, r, dropped, attempts } = await droppedStop('before stop');
    expect(dropped?.outcome).toBe('dropped');
    const claim = encodeClaimFrame({ t: 'claim', turn: r.snapshot().turn });
    r.stream.fromClient(claim);
    await r.talk(600);
    expect(r.snapshot().speaker?.claims?.[0]?.outcome).toBe('failed');
    expect(ferret.state.interrupts).toBe(0);
    r.stream.fromClient(claim);
    await r.talk(600);
    expect(r.snapshot().speaker?.claims?.[0]?.outcome).toBe('sent');
    expect(attempts).toEqual([{ now: true }, { now: true }]);
    expect(ferret.state.interrupts).toBe(1);
    expect(ferret.state.queued).toEqual([]);
  });

  test('a refusal after the stop was pressed: the retry goes plain, replacement work is not stopped again', async () => {
    const { ferret, r, dropped, attempts } = await droppedStop('after stop');
    expect(dropped?.outcome).toBe('dropped');
    const claim = encodeClaimFrame({ t: 'claim', turn: r.snapshot().turn });
    r.stream.fromClient(claim);
    await r.talk(600);
    expect(r.snapshot().speaker?.claims?.[0]?.outcome).toBe('failed');
    expect(ferret.state.interrupts).toBe(1);
    ferret.work(); // the ferret started other work since
    r.stream.fromClient(claim);
    await r.talk(600);
    expect(r.snapshot().speaker?.claims?.[0]?.outcome).toBe('sent');
    expect(attempts).toEqual([{ now: true }, undefined]);
    expect(ferret.state.interrupts).toBe(1);
    expect(ferret.state.active).toBe(true);
  });

  test('the page already interrupted this turn, then the claim is tapped twice: plain both times, one interrupt', async () => {
    const { ferret, r, d, dropped, attempts } = await droppedStop();
    expect(dropped?.outcome).toBe('dropped');
    const n = r.snapshot().turn;
    ferret.interrupt();
    r.stream.fromClient(encodeInterruptedFrame({ t: 'interrupted', turn: n }));
    ferret.work();
    const claim = encodeClaimFrame({ t: 'claim', turn: n });
    r.stream.fromClient(claim);
    await r.talk(2_000);
    d.pump();
    r.stream.fromClient(claim);
    await r.talk(2_000);
    d.pump();
    expect(attempts).toEqual([undefined]);
    expect(ferret.state.interrupts).toBe(1);
    expect(ferret.state.active).toBe(true);
  });
});

describe("the Mailbox's refusal of a send-now, as the voice send reads it", () => {
  const refuse = (code: string) => async () => err({ code, message: 'no' });
  const sent = (code: string, now: boolean) =>
    conversationSend({ send: refuse(code) as never })('f1', 'Stop.', 's1', now ? { now: true } : undefined);

  test.each(['input_pending', 'plugin_unavailable', 'held', 'session_launching', 'conversation_terminal_unavailable'])(
    '%s on a send-now came before the press',
    async code => {
      expect(await sent(code, true)).toEqual({ ok: false, code: 'send_refused', beforeStop: true });
    },
  );

  test.each([
    ['send_refused', true],
    ['unconfirmed', true],
    ['input_pending', false],
  ])('%s (send-now: %p) says nothing of the press', async (code, now) => {
    expect(await sent(code, now)).toEqual({ ok: false, code: 'send_refused' });
  });

  test('an accepted send is ok', async () => {
    expect(await conversationSend({ send: (async () => ok({})) as never })('f1', 'Stop.', 's1')).toEqual({ ok: true });
  });
});
