import { describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { type StreamSnapshot, encodeClaimFrame, SPEAKER_CLAIM_KEPT } from '../../../contract/index.ts';
import { DroppedTurns } from '../../../daemon/lib/speaker/dropped.ts';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { SPEAKER_THRESHOLDS } from '../../../daemon/lib/speaker/thresholds.ts';
import { cosine } from '../../../daemon/lib/speaker/vectors.ts';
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
    claim(r, 1); // the caller's own turn: sent normally, never dropped
    await r.talk(400);
    expect(r.sent).toHaveLength(1);
    expect(claims(r)).toEqual([
      { turn: 999, outcome: 'dropped', code: 'claim_expired' },
      { turn: 1, outcome: 'dropped', code: 'claim_expired' },
    ]);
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
    claim(r, newest);
    await r.talk(400);
    expect(r.sent).toHaveLength(2); // the caller's turn, and the newest dropped one
    expect(claims(r)).toEqual([
      { turn: oldest, outcome: 'dropped', code: 'claim_expired' },
      { turn: newest, outcome: 'sent', sendId: `spk123:${newest}` },
    ]);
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
