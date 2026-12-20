import { describe, expect, test } from 'bun:test';
import type { BusPeer, BusRequestId, BusResult } from '@ferretry/kernel/contract/bus';
import { fixedClock } from '@ferretry/kernel/testing';
import { instantFromEpochMs } from '@ferretry/std';
import type { TailsApi } from '../../../tail/lib/api.ts';
import { LOOK_REPEAT_MS, createLookSender, paneLookOf } from '../../../tail/lib/looks.ts';

type Call = {
  readonly body: { ferretId: string; at: string; look: string };
  readonly answer: (r: BusResult<null>) => void;
};
const yes: BusResult<null> = { ok: true, value: null };
const no: BusResult<null> = { ok: false, error: { code: 'refused', reason: 'no-tail', sentence: 'x' } as never };
const flush = () => new Promise<void>(resolve => setImmediate(resolve));

function world(files: Record<string, string> = { oak: 'fake\0/h/oak.jsonl', elm: 'fake\0/h/elm.jsonl' }) {
  const clock = fixedClock();
  const calls: Call[] = [];
  const peer = {
    call: (_id: BusRequestId, method: string, body: Call['body']) => {
      expect(method).toBe('tails.look');
      return new Promise<BusResult<null>>(resolve => calls.push({ body, answer: resolve }));
    },
  } as unknown as BusPeer<TailsApi>;
  const sender = createLookSender({
    clock,
    newId: () => 'id' as BusRequestId,
    attached: ferret => files[ferret],
  });
  sender.onState('up', () => peer);
  const look = (ferret: string, frame: string, text = `screen ${frame}`) =>
    sender.offer(ferret, { frame, text, at: instantFromEpochMs(clock.nowMs()) });
  return { clock, calls, sender, look, files, peer };
}

describe('the look sender: one slot per ferret, sent once answered', () => {
  test('a look is sent as one call with the ferret, its time and the masked text', () => {
    const { look, calls } = world();
    look('oak', 'f1', 'masked screen');
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body.ferretId).toBe('oak');
    expect(calls[0]?.body.look).toBe('masked screen');
  });

  test('a frame the host answered is not sent again while it stands still, until 30 s have passed', async () => {
    const { look, calls, clock } = world();
    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();

    look('oak', 'f1');
    expect(calls).toHaveLength(1);
    await clock.advance(LOOK_REPEAT_MS - 1);
    look('oak', 'f1');
    expect(calls).toHaveLength(1);
    await clock.advance(1);
    look('oak', 'f1');
    expect(calls).toHaveLength(2);
  });

  test('a different frame is sent at once', async () => {
    const { look, calls } = world();
    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();
    look('oak', 'f2');
    expect(calls).toHaveLength(2);
  });

  test('a look the host refused, or never answered, does not count as sent: the same frame goes again', async () => {
    const { look, calls } = world();
    look('oak', 'f1');
    calls[0]?.answer(no);
    await flush();
    look('oak', 'f1');
    expect(calls).toHaveLength(2);
  });

  test('while one look is out the newest replaces an unsent one: two looks never go at once, the middle one is lost', async () => {
    const { look, calls } = world();
    look('oak', 'f1');
    look('oak', 'f2');
    look('oak', 'f3');
    expect(calls).toHaveLength(1);

    calls[0]?.answer(yes);
    await flush();
    expect(calls.map(call => call.body.look)).toEqual(['screen f1', 'screen f3']);
    calls[1]?.answer(yes);
    await flush();
    expect(calls).toHaveLength(2);
  });

  test('a waiting look of the frame just sent is not sent again', async () => {
    const { look, calls } = world();
    look('oak', 'f1');
    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();
    expect(calls).toHaveLength(1);
  });

  test('ferrets do not wait for each other', () => {
    const { look, calls } = world();
    look('oak', 'f1');
    look('elm', 'f1');
    expect(calls.map(call => call.body.ferretId)).toEqual(['oak', 'elm']);
  });

  test('a ferret with no tail sends nothing, and a frame sent for another file or harness is not "sent"', async () => {
    const { look, calls, files } = world();
    look('ghost', 'f1');
    expect(calls).toHaveLength(0);

    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();
    files.oak = 'fake\0/h/oak-2.jsonl';
    look('oak', 'f1');
    expect(calls).toHaveLength(2);
  });

  test('a link going down or coming up forgets what was sent and what waited, and a late answer is not counted', async () => {
    const { look, calls, sender, peer } = world();
    look('oak', 'f1');
    look('oak', 'f2');
    sender.onState('stopped', () => peer);
    look('oak', 'f3');
    expect(calls).toHaveLength(1); // down: nothing is sent, nothing is kept

    sender.onState('up', () => peer);
    calls[0]?.answer(yes); // the answer of the old link
    await flush();
    expect(calls).toHaveLength(1); // the waiting f2 died with its link

    look('oak', 'f1'); // the same frame goes again on the new link
    expect(calls).toHaveLength(2);
  });

  test('a ferret that left the roster is forgotten: its frame goes again when it returns', async () => {
    const { look, calls, sender } = world();
    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();

    sender.keep(new Set(['elm']));
    look('oak', 'f1');
    expect(calls).toHaveLength(2);
  });

  test('what is older than the repeat time is pruned when a newer answer is kept', async () => {
    const { look, calls, clock, sender } = world();
    look('oak', 'f1');
    calls[0]?.answer(yes);
    await flush();
    await clock.advance(LOOK_REPEAT_MS + 1);
    look('elm', 'f1');
    calls[1]?.answer(yes);
    await flush();
    expect(sender.remembered()).toBe(1);
  });

  test('a look with no link is dropped', () => {
    const { calls, files } = world();
    const clock = fixedClock();
    const idle = createLookSender({ clock, newId: () => 'i' as BusRequestId, attached: f => files[f] });
    idle.offer('oak', { frame: 'f', text: 't', at: instantFromEpochMs(1) });
    expect(calls).toHaveLength(0);
  });

  test('a ferret that has left when its answer is back is not remembered', async () => {
    const { look, calls, sender } = world();
    look('oak', 'f1');
    sender.keep(new Set());
    calls[0]?.answer(yes);
    await flush();
    expect(sender.remembered()).toBe(0);
  });

  test('a runner look gives the tail its frame and status text, and nothing when it has not both', () => {
    const at = instantFromEpochMs(5);
    const base = { working: false, atPrompt: true, permission: false };
    expect(paneLookOf({ ...base, frame: 'f', status: 's' }, at)).toEqual({ frame: 'f', text: 's', at });
    expect(paneLookOf({ ...base, frame: 'f' }, at)).toBeUndefined();
    expect(paneLookOf({ ...base, status: 's' } as never, at)).toBeUndefined();
  });
});
