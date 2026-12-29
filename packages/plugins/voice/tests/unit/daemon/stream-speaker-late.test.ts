import { describe, expect, test } from 'bun:test';
import { PrintKeeper } from '../../../daemon/lib/speaker/keep.ts';
import { CALLER, FakeEmbedder, OTHER, chat, rig, started, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * A LOCK WHOSE MODEL IS STILL BEING DOWNLOADED when the call begins: every voice is heard until it is here, and it then joins the
 * running call between two turns, never inside one. The real `VoiceStream` over a fake embedder.
 */

const COMING = { ok: false, sentence: 'It is still being downloaded.', why: 'downloading' } as const;

/** An embedder whose model is on its way: `land` ends the download with what `available()` says from then on. */
const onItsWay = () => {
  const fake = new FakeEmbedder();
  const download = Promise.withResolvers<void>();
  fake.availability = COMING;
  fake.download = download.promise;
  return {
    fake,
    land: (availability: FakeEmbedder['availability'] = { ok: true }) => {
      fake.availability = availability;
      download.resolve();
    },
  };
};
const said = { words: (voice: Float32Array) => (voice === CALLER ? 'caller words' : 'the video says buy now') };

describe('the lock joins a call that is running', () => {
  test('landed inside an open turn: that turn is heard whole and teaches nothing, the next one is learned', async () => {
    const { fake, land } = onItsWay();
    const { r } = await started({ speaker: fake, ...said });
    expect(r.snapshot().speaker).toEqual({ lock: 'coming' });
    fake.voice = OTHER;
    await r.talk(2_000, true);
    expect(r.snapshot().state).toBe('hearing');
    land();
    await r.talk(2_000, true);
    expect(r.snapshot().speaker).toEqual({ lock: 'coming' });
    await r.talk(1_500);
    expect(r.sent).toHaveLength(1);
    expect(fake.calls).toEqual([]);
    // No turn is open: it has joined, and has learned nobody yet, least of all the voice that spoke before it was there.
    expect(r.snapshot().speaker).toEqual({ lock: 'learning' });
    await turn(r, fake, CALLER);
    expect(r.snapshot().speaker?.lock).toBe('locked');
    await turn(r, fake, OTHER, 3_000);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    expect(r.logs.filter(line => line.fields?.reason === 'arrived')).toHaveLength(1);
  });

  test('landed while nobody speaks: it joins at once', async () => {
    const { fake, land } = onItsWay();
    const { r } = await started({ speaker: fake });
    land();
    await r.talk(1_000);
    expect(r.snapshot().speaker).toEqual({ lock: 'learning' });
  });

  test('a voiceprint kept from the stream before is in force from then on, and is not lost when the call ends first', async () => {
    const keeper = new PrintKeeper();
    const prints = () => keeper.forDevice('device:a', () => 0);
    const first = await started({ prints: prints(), ...said });
    await turn(first.r, first.fake, CALLER);
    first.r.stream.close();

    const never = onItsWay();
    const second = await started({ speaker: never.fake, prints: prints(), ...said });
    expect(second.r.snapshot().speaker).toEqual({ lock: 'coming' });
    second.r.stream.close();

    const late = onItsWay();
    const third = await started({ speaker: late.fake, prints: prints(), ...said });
    late.land();
    await third.r.talk(1_000);
    expect(third.r.snapshot().speaker?.lock).toBe('locked');
    await turn(third.r, late.fake, OTHER);
    expect(third.r.sent).toHaveLength(0);
  });
});

describe('the lock does not come', () => {
  test('the download fails: the call says so, with a fixed code in the log, and goes on hearing every voice', async () => {
    const { fake, land } = onItsWay();
    const { r } = await started({ speaker: fake });
    land({ ok: false, sentence: 'native text at /secret/path', why: 'not_downloaded' });
    await turn(r, fake, CALLER);
    await turn(r, fake, OTHER);
    expect(r.sent).toHaveLength(2);
    expect(r.snapshot().speaker).toEqual({ lock: 'failed' });
    expect(r.logs.filter(line => line.fields?.lock === 'failed').map(line => line.fields?.reason)).toEqual([
      'not_downloaded',
    ]);
  });

  test('a download that failed before the call is said at once, and is not waited for', async () => {
    const fake = new FakeEmbedder();
    fake.availability = { ok: false, sentence: 'x', why: 'not_downloaded' };
    const { r } = await started({ speaker: fake });
    expect(r.snapshot().speaker).toEqual({ lock: 'failed' });
    expect(fake.asked).toBe(1);
  });

  test('it will not load, or the question itself fails: unavailable; it is still missing after the wait: failed; nobody asks a third time', async () => {
    const answers: [() => void, FakeEmbedder, string][] = [];
    for (const [answer, reason] of [
      [{ ok: false, sentence: 'x' }, 'not_available'],
      [COMING, 'not_downloaded'],
    ] as const) {
      const { fake, land } = onItsWay();
      answers.push([() => land(answer), fake, reason]);
    }
    const broken = onItsWay();
    answers.push([
      () => {
        broken.fake.available = async () => {
          throw new Error('boom');
        };
        broken.land();
      },
      broken.fake,
      'probe_failed',
    ]);
    for (const [land, fake, reason] of answers) {
      const { r } = await started({ speaker: fake });
      land();
      await r.talk(400);
      const lock = reason === 'not_downloaded' ? 'failed' : 'unavailable';
      expect(r.snapshot().speaker).toEqual({ lock });
      expect(r.logs.find(line => line.fields?.lock === lock)?.fields?.reason).toBe(reason);
      expect(fake.asked).toBeLessThanOrEqual(2);
    }
  });

  test('the call ends while it waits: nothing is loaded after it', async () => {
    const { fake, land } = onItsWay();
    const r = await rig({ speaker: fake });
    r.start(chat);
    await r.talk(1_500);
    expect(fake.asked).toBe(1);
    r.stream.close();
    land();
    await Bun.sleep(5);
    expect(fake.asked).toBe(1);
  });
});
