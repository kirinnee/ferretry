import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  type StreamSnapshot,
  decodeDownlinkUnit,
  encodeClaimFrame,
  framesFor,
  REPLY_AUDIO_SAMPLES,
  SPEAKER_CLAIM_KEPT,
  SPEAKER_CLAIM_SHOWN_MS,
} from '../../../contract/index.ts';
import { DroppedTurns } from '../../../daemon/lib/speaker/dropped.ts';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { cosine } from '../../../daemon/lib/speaker/vectors.ts';
import type { Deliverer } from '../../../daemon/lib/stream/deliver.ts';
import { newWords, packUnit } from '../../../daemon/lib/stream/units.ts';
import {
  CALLER,
  OTHER,
  THIRD,
  chat,
  started,
  turn,
  type FakeEmbedder,
  type Rig,
} from '../../support/daemon/speaker-rig.ts';

/**
 * "THAT WAS ME" on the machine: a turn the speaker lock dropped can be sent by the person's one tap. The real `VoiceStream` over a
 * fake embedder (`speaker-rig.ts`): another voice is dropped and greyed, then claimed.
 */

/** The fewest characters of live words that must fit beside a claim result, the last outcome and the reply audio. */
const LIVE_WORDS_MIN = 60;

const words = (voice: Float32Array): string => (voice === CALLER ? 'caller words' : 'the video says buy now');

const claim = (r: Rig, turnNumber: number): void =>
  r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: turnNumber }));
const claims = (r: Rig): NonNullable<StreamSnapshot['speaker']>['claims'] => r.snapshot().speaker?.claims;

/** A locked call in which `OTHER` was dropped once: the turn number of that drop. */
async function droppedOnce(): Promise<{ r: Rig; fake: FakeEmbedder; dropped: number }> {
  const { r, fake } = await started({ words });
  await turn(r, fake, CALLER);
  await turn(r, fake, OTHER, 3_000);
  const last = r.snapshot().last;
  expect(last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
  return { r, fake, dropped: last?.turn ?? -1 };
}

describe('"That was me": a dropped turn is sent once, under its own send id', () => {
  test("the words go as the person's message, with the turn's usual send id, and the snapshot says sent", async () => {
    const { r, dropped } = await droppedOnce();
    expect(r.sent).toHaveLength(1);
    claim(r, dropped);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(r.sent[1]).toContain('the video says buy now');
    expect(r.sendIds[1]).toBe(`spk123:${dropped}`);
    expect(claims(r)).toEqual([{ turn: dropped, outcome: 'sent', sendId: `spk123:${dropped}` }]);
    // `last` is the newest turn's outcome and is not touched: the page must not think a turn is still open.
    expect(r.snapshot().last).toMatchObject({ turn: dropped, outcome: 'dropped', code: 'other_speaker' });
  });

  test('a double tap, and a replay later, are one message', async () => {
    const { r, dropped } = await droppedOnce();
    claim(r, dropped);
    claim(r, dropped);
    await r.talk(400);
    claim(r, dropped);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(r.sendIds).toEqual([expect.stringMatching(/^spk123:/u), `spk123:${dropped}`]);
    expect(claims(r)).toEqual([{ turn: dropped, outcome: 'sent', sendId: `spk123:${dropped}` }]);
  });

  test('a turn the machine does not hold answers with the fixed code and sends nothing', async () => {
    const { r } = await droppedOnce();
    claim(r, 999); // never heard
    await r.talk(400);
    expect(claims(r)).toEqual([{ turn: 999, outcome: 'dropped', code: 'claim_expired' }]);
    claim(r, 1); // the caller's own turn: sent normally, never dropped
    await r.talk(400);
    expect(r.sent).toHaveLength(1);
    expect(claims(r)).toEqual([{ turn: 1, outcome: 'dropped', code: 'claim_expired' }]);
  });

  test('only the last few dropped turns are held: the oldest is too late', async () => {
    const { r, fake } = await started({ words });
    await turn(r, fake, CALLER);
    const droppedTurns: number[] = [];
    for (let each = 0; each < SPEAKER_CLAIM_KEPT + 1; each += 1) {
      await turn(r, fake, OTHER, 1_800);
      droppedTurns.push(r.snapshot().last?.turn ?? -1);
    }
    expect(new Set(droppedTurns).size).toBe(SPEAKER_CLAIM_KEPT + 1);
    const [oldest, newest] = [droppedTurns[0] ?? -1, droppedTurns.at(-1) ?? -1];
    claim(r, oldest);
    await r.talk(400);
    expect(claims(r)).toEqual([{ turn: oldest, outcome: 'dropped', code: 'claim_expired' }]);
    claim(r, newest);
    await r.talk(400);
    expect(r.sent).toHaveLength(2); // the caller's turn, and the newest dropped one
    expect(claims(r)).toEqual([{ turn: newest, outcome: 'sent', sendId: `spk123:${newest}` }]);
  });

  test('a send that fails leaves the turn claimable: it says failed, and a second tap sends it', async () => {
    const { r, dropped } = await droppedOnce();
    r.control.refuseSend = true;
    claim(r, dropped);
    await r.talk(400);
    expect(claims(r)).toEqual([{ turn: dropped, outcome: 'failed', code: 'send_failed' }]);
    expect(r.sent).toHaveLength(1);
    r.control.refuseSend = false;
    claim(r, dropped);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    expect(claims(r)).toEqual([{ turn: dropped, outcome: 'sent', sendId: `spk123:${dropped}` }]);
  });

  test('a claim after the grant to chat is revoked sends nothing: the stream says so and closes', async () => {
    const { r, dropped } = await droppedOnce();
    r.control.chatGranted = false;
    claim(r, dropped);
    await r.talk(400);
    expect(r.sent).toHaveLength(1);
    expect(r.snapshot().error).toMatchObject({ code: 'fleet_not_granted' });
    expect(r.closes).not.toHaveLength(0);
  });

  test('a claim for a turn the stream already sent is refused without forgetting the send: no second message however often it comes', async () => {
    const { r, dropped } = await droppedOnce();
    claim(r, dropped);
    await r.talk(400);
    expect(r.sent).toHaveLength(2);
    const { deliverer } = r.stream as unknown as { deliverer: Deliverer };
    expect(await deliverer.claim('again', dropped, () => undefined)).toBe(false);
    expect(await deliverer.claim('again', dropped, () => undefined)).toBe(false);
    expect(r.sent).toHaveLength(2);
  });

  test('claiming changes nothing else: no question, no re-learning, the lock stays locked, the next dropped voice is still dropped', async () => {
    const { r, fake, dropped } = await droppedOnce();
    claim(r, dropped);
    await r.talk(400);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked' });
    expect(r.snapshot().speaker?.ask).toBeUndefined();
    await turn(r, fake, THIRD, 3_000); // a voice the print did not learn from
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked' });
  });

  test('a stream with the lock off holds no dropped turn: any claim is too late', async () => {
    const { r, fake } = await started({ words }, { ...chat, speaker: 'off' });
    await turn(r, fake, OTHER, 3_000);
    claim(r, 0);
    await r.talk(400);
    expect(r.sent).toHaveLength(1); // the turn went as normal
    expect(claims(r)).toEqual([{ turn: 0, outcome: 'dropped', code: 'claim_expired' }]);
  });
});

describe('"That was me" teaches the voiceprint', () => {
  test('the claimed windows adapt the current print: that voice scores nearer it afterwards, and the log says so', async () => {
    const { r, fake, dropped } = await droppedOnce();
    const scores = (): number[] =>
      r.logs.flatMap(line =>
        line.fields?.verdict === 'other' && line.fields.score !== undefined ? [Number(line.fields.score)] : [],
      );
    expect(Math.max(...scores())).toBe(0); // the other voice did not resemble the print at all
    claim(r, dropped);
    await r.talk(400);
    expect(r.logs.some(line => line.fields?.claim === 'sent' && line.fields.adapted === true)).toBe(true);
    await turn(r, fake, OTHER, 3_000);
    // The print moved toward it (by what the one dropped turn held), though one tap does not let that voice in.
    expect(scores().at(-1)).toBeGreaterThan(0.3);
    expect(r.snapshot().speaker).toMatchObject({ lock: 'locked' });
  });

  test('never past the cap: the enrolment stays at least its share of the print, whatever is claimed', () => {
    const lock = new SpeakerLock();
    const unit = (degrees: number): Float32Array =>
      Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);
    const caller = unit(0);
    const other = unit(90);
    // Enrol: 3 s of the caller's windows lock the voiceprint.
    for (let each = 0; each < 4; each += 1) lock.observe({ embedding: caller, seconds: 0.75, atMs: each * 750 });
    expect(lock.state).toBe('locked');
    const before = lock.label(other).score;
    // An hour of another voice, claimed again and again.
    for (let each = 0; each < 50; each += 1) expect(lock.adaptFrom([{ embedding: other, seconds: 60 }])).toBe(true);
    const share = SPEAKER_THRESHOLDS.enrolShareMin;
    // Half enrolment (the caller) and half adapted (the other voice): the print is at 45 degrees, never nearer the other voice.
    expect(lock.label(caller).score).toBeGreaterThanOrEqual(Math.cos(Math.atan2(1 - share, share)) - 1e-6);
    expect(lock.label(other).score).toBeLessThanOrEqual(Math.sin(Math.atan2(1, 1)) + 1e-6);
    expect(lock.label(other).score).toBeGreaterThan(before);
    expect(cosine(caller, other)).toBeCloseTo(0, 6);
  });

  test('with no print held (still learning) it adapts nothing', () => {
    const lock = new SpeakerLock();
    expect(lock.adaptFrom([{ embedding: Float32Array.of(1, 0, 0, 0), seconds: 1 }])).toBe(false);
    lock.observe({ embedding: Float32Array.of(1, 0, 0, 0), seconds: 0.75, atMs: 0 });
    expect(lock.state).toBe('learning');
    expect(lock.adaptFrom([{ embedding: Float32Array.of(0, 1, 0, 0), seconds: 1 }])).toBe(false);
  });
});

describe('what is kept is in memory only', () => {
  test('the store forgets everything when the stream ends', () => {
    const kept = new DroppedTurns();
    kept.keep(3, 'words', [{ embedding: Float32Array.of(1, 0), seconds: 1 }]);
    expect(kept.claim(3)).toEqual({ kind: 'send', words: 'words' });
    kept.clear();
    expect(kept.size).toBe(0);
    expect(kept.claim(3)).toEqual({ kind: 'expired' });
  });

  test('no file is touched: the modules import no file system, and a whole claim leaves a state directory empty', async () => {
    for (const path of ['daemon/lib/speaker/dropped.ts', 'daemon/lib/stream/speaker-gate.ts']) {
      const source = readFileSync(join(import.meta.dir, '../../..', path), 'utf8');
      expect(source).not.toMatch(/from ['"](?:node:)?(?:fs|fs\/promises|os|path)['"]/u);
      expect(source).not.toMatch(/writeFile|appendFile|createWriteStream|Bun\.write/u);
    }
    // The machine's state directory is where anything durable would go: a claim, and the stream ending, leave it empty.
    const state = mkdtempSync(join(tmpdir(), 'fy-claim-state-'));
    const home = process.env.FY_HOME;
    process.env.FY_HOME = state;
    try {
      const { r, dropped } = await droppedOnce();
      claim(r, dropped);
      await r.talk(400);
      r.stream.close();
      expect(readdirSync(state)).toEqual([]);
    } finally {
      if (home === undefined) delete process.env.FY_HOME;
      else process.env.FY_HOME = home;
      rmSync(state, { recursive: true, force: true });
    }
  });
});

describe('"That was me": its result never starves the live words', () => {
  /** A class A unit while the reply audio plays: the words, the last outcome and the claims share one 510 byte slot. */
  async function packedAfterClaims(taps: readonly number[]): Promise<ReturnType<typeof decodeDownlinkUnit>> {
    const { r, dropped } = await droppedOnce();
    for (const tap of taps) claim(r, tap < 0 ? dropped : tap);
    await r.talk(400);
    const snapshot = r.snapshot();
    const words = newWords(
      undefined,
      snapshot.turn,
      'the live caption goes on while the reply plays '.repeat(8),
      false,
    );
    return decodeDownlinkUnit(
      'a',
      packUnit({
        linkClass: 'a',
        base: { ...snapshot, reply: 'ready' },
        words,
        reply: {
          state: 'ready',
          sound: {
            audio: { id: 7, samples: REPLY_AUDIO_SAMPLES, last: false },
            packets: Array.from({ length: framesFor(REPLY_AUDIO_SAMPLES) }, () => new Uint8Array(24)),
          },
        },
      }),
    );
  }

  test('the most claims a snapshot can hold, beside the reply audio, still leave the last outcome and a useful run of live words', async () => {
    const decoded = await packedAfterClaims([997, 998, 999, -1]);
    expect(decoded.snapshot.last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(decoded.snapshot.words?.text.length ?? 0).toBeGreaterThanOrEqual(LIVE_WORDS_MIN);
    // ...and the page is still told how the tap ended.
    expect(decoded.snapshot.speaker?.claims).toContainEqual(expect.objectContaining({ outcome: 'sent' }));
  });

  test('a result is sent for a short while only, then the key goes quiet again', async () => {
    const { r, dropped } = await droppedOnce();
    claim(r, dropped);
    await r.talk(400);
    expect(claims(r)).toHaveLength(1);
    await r.talk(SPEAKER_CLAIM_SHOWN_MS);
    expect(claims(r)).toBeUndefined();
  });
});

describe('"That was me" on a mixed turn teaches only the person\'s windows', () => {
  /** A voice whose cosine to the caller is cos(degrees). */
  const lookalike = (degrees: number): Float32Array =>
    Float32Array.of(Math.cos((degrees * Math.PI) / 180), Math.sin((degrees * Math.PI) / 180), 0, 0);

  test("the other voice's windows are left out: the print moves toward the person, not toward the television", async () => {
    // What the engine heard: the person's three words in the first 3 s, then two of the television's other host.
    const timed: [string, number][] = [
      ['owner', 200],
      ['words', 1_000],
      ['here', 2_000],
      ['tv', 4_200],
      ['host', 4_800],
    ];
    const { r, fake } = await started({ timed });
    await turn(r, fake, CALLER);
    expect(r.sent).toHaveLength(1);
    // One turn: the person, then the television run on after them, and stage 2 (the person's stretch alone) fails.
    fake.stretchVoice = lookalike(68);
    fake.voice = CALLER;
    await r.talk(3_800, 'strong');
    fake.voice = OTHER;
    await r.talk(1_000, true);
    await r.talk(1_500);
    // The first turn the lock dropped is this one (what the television goes on saying after it is another turn).
    const mixed = r.snapshots().find(snapshot => snapshot.last?.outcome === 'dropped')?.last;
    expect(mixed).toBeDefined(); // stage 2 failed: nothing of it went
    claim(r, mixed?.turn ?? -1);
    await r.talk(400);
    expect(r.sent.at(-1)).toContain('owner words here');
    expect(r.sent.at(-1)).not.toContain('host'); // only the person's words go
    expect(r.logs.some(line => line.fields?.claim === 'sent' && line.fields.adapted === true)).toBe(true);
    // The television's host scored nothing against the print before, and still scores nothing: it never taught it.
    fake.stretchVoice = undefined;
    await turn(r, fake, OTHER, 3_000);
    const score = r.logs.filter(line => line.fields?.verdict === 'other').at(-1)?.fields?.score;
    expect(Number(score)).toBeLessThan(0.01);
  });
});
