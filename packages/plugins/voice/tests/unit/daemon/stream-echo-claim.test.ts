import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame, encodeSpeakFrame, type StreamSnapshot } from '../../../contract/index.ts';
import type { StreamParts } from '../../../daemon/lib/stream/session.ts';
import { CALLER, chat, FakeEmbedder, NEAR, OTHER, rig, type Rig, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * AN ECHO THE PERSON CAN CLAIM. The reply asks "A, or B?" and one second after it ends the person answers "B": the same words
 * as the end of the reply, so the machine drops it as the reply's own sound. The person's one press ("That was me") must send those
 * words, once, when the lock heard the caller; when it heard only another voice, nothing is kept and nothing is offered.
 */

const LINE = 'Shall I repaint the small shed in dark green, or would you rather keep the plain grey boards?';
const ANSWER = 'Keep the plain grey boards.';
const machine = (): NonNullable<StreamParts['reply']> => ({
  view: async () => ({ state: 'ready' }) as Awaited<ReturnType<NonNullable<StreamParts['reply']>['view']>>,
  warm: async () => undefined,
  speak: async text => ({ samples: new Float32Array(text.length * 1_600).fill(0.5), speakMs: 10 }),
});

/** A locked call (one owner turn), then the reply, then `voice` says ANSWER one second after the reply's last sound. */
async function answered(voice: Float32Array, options: { speaker?: 'on' | 'off'; timeline?: boolean } = {}) {
  const fake = new FakeEmbedder();
  let heard = 'please check the build';
  const r = await rig({ speaker: fake, reply: machine(), words: () => heard });
  r.start({
    ...chat,
    reply: 'machine',
    speaker: options.speaker ?? 'on',
    ...(options.timeline === true ? { timeline: 1 } : {}),
  });
  await r.talk(1_500);
  await turn(r, fake, CALLER);
  r.stream.fromClient(encodeSpeakFrame({ t: 'speak', id: 0, text: LINE }));
  await r.talk(LINE.length * 100, false, options.timeline === true); // the page marks each unit it captured while the reply was heard
  await r.talk(1_000);
  heard = ANSWER;
  fake.voice = voice;
  await r.talk(1_500, true);
  await r.talk(3_000);
  return r;
}
const claim = (r: Rig, turnNumber: number): void =>
  r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: turnNumber }));
const claims = (r: Rig): StreamSnapshot['speaker'] => r.snapshot().speaker;

describe('an echo the caller said is kept for one press', () => {
  test('it ends dropped as an echo, offers a claim, and the claim sends exactly those words once', async () => {
    const r = await answered(CALLER);
    const last = r.snapshot().last;
    expect(last).toMatchObject({ outcome: 'dropped', code: 'echo', claimable: true });
    expect(r.sent).toHaveLength(1);
    claim(r, last?.turn ?? -1);
    claim(r, last?.turn ?? -1); // a double press is one message
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain(ANSWER);
    expect(claims(r)?.claims).toEqual([
      { turn: last?.turn ?? -1, outcome: 'sent', sendId: `spk123:${last?.turn ?? -1}` },
    ]);
  });

  test('a voice the lock cannot place (unsure) is still offered the claim: a short answer is often unsure, not the caller', async () => {
    const r = await answered(NEAR);
    const last = r.snapshot().last;
    expect(last).toMatchObject({ outcome: 'dropped', code: 'echo', claimable: true });
    claim(r, last?.turn ?? -1);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain(ANSWER);
  });

  test('a lock that is off offers the claim too', async () => {
    const r = await answered(CALLER, { speaker: 'off' });
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo', claimable: true });
  });

  test('another voice only: still dropped as an echo, but nothing is kept and no claim is offered', async () => {
    const r = await answered(OTHER);
    // The same words in another voice may end as two turns (the lock cuts where the voice changes): look at the echo one.
    const last = r.snapshots().find(snapshot => snapshot.last?.code === 'echo')?.last;
    expect(last).toMatchObject({ outcome: 'dropped', code: 'echo' });
    expect(last?.claimable).toBeUndefined();
    expect(r.snapshots().some(snapshot => snapshot.last?.claimable === true)).toBe(false);
    claim(r, last?.turn ?? -1);
    await r.talk(400);
    expect(r.sent).toHaveLength(1);
    expect(claims(r)?.claims).toEqual([{ turn: last?.turn ?? -1, outcome: 'dropped', code: 'claim_expired' }]);
  });
});

describe('the log says how an echo was refused, in numbers only', () => {
  const fieldsOf = (r: Rig) => r.logs.find(entry => entry.message === 'voice.stream.echo_dropped')?.fields;

  test('on the page\u2019s own marks: near the reply and the time since it are read from them, for the lock and the echo guard', async () => {
    const r = await answered(CALLER, { timeline: true });
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'echo', claimable: true });
    const fields = fieldsOf(r);
    expect(fields).toMatchObject({ near: true, onlyCaller: true });
    expect(Number(fields?.sinceReplyEndMs)).toBeGreaterThan(500);
    expect(Number(fields?.sinceReplyEndMs)).toBeLessThan(1_800);
  });

  test('the caller’s own voice: how long after the reply, how many windows by label, the best score, the lock', async () => {
    const r = await answered(CALLER);
    const fields = fieldsOf(r);
    expect(fields).toMatchObject({ words: 5, onlyCaller: true, lock: 'locked' });
    expect(Number(fields?.sinceReplyEndMs)).toBeGreaterThan(500);
    expect(Number(fields?.sinceReplyEndMs)).toBeLessThan(1_800);
    expect(Number(fields?.me)).toBeGreaterThan(0);
    expect(fields?.other).toBe(0);
    expect(typeof fields?.best).toBe('number');
    expect(fields?.near).toBe(true);
    expect(JSON.stringify(r.logs)).not.toContain('grey');
  });

  test('another voice: onlyCaller is false', async () => {
    const r = await answered(OTHER);
    expect(fieldsOf(r)?.onlyCaller).toBe(false);
  });

  test('a lock that is not locked leaves onlyCaller out', async () => {
    const r = await answered(CALLER, { speaker: 'off' });
    const fields = fieldsOf(r);
    expect(fields).toBeDefined();
    expect(fields).not.toHaveProperty('onlyCaller');
  });

  test('the dropped line of a refused turn carries the same numbers', async () => {
    const r = await answered(OTHER);
    const line = r.logs.find(entry => entry.message === 'voice.stream.dropped');
    expect(line?.fields).toMatchObject({ code: 'echo', onlyCaller: false, lock: 'locked' });
    expect(typeof line?.fields?.sinceReplyEndMs).toBe('number');
  });
});
