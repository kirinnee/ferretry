import { describe, expect, test } from 'bun:test';
import { PRINT_LEASE_MS, PrintKeeper } from '../../../daemon/lib/speaker/keep.ts';
import { SpeakerLock } from '../../../daemon/lib/speaker/lock.ts';
import { CALLER, FakeEmbedder, OTHER, chat, rig, started, turn } from '../../support/daemon/speaker-rig.ts';

/**
 * THE SPEAKER PRINT SURVIVES A REOPEN (owner call 2026-12-20: "turn 1 lock 'learning' after each reopen"). A voice-mode session
 * opens a new stream whenever the old one ends; the real `VoiceStream` over a fake embedder is closed and a second one opened
 * for the same device and session, which must be locked at once and still judge another voice as another voice. A NEW session,
 * another device or a stream that waited past the lease learns afresh.
 */

const device = (keeper: PrintKeeper, who: string, now = { at: 0 }) => keeper.forDevice(who, () => now.at);

describe('the speaker print across a reopen', () => {
  test('the next stream of the same session on the same device starts locked, and the print still tells another voice', async () => {
    const keeper = new PrintKeeper();
    const first = await started({
      prints: device(keeper, 'device:a'),
      words: v => (v === CALLER ? 'caller words' : 'the video'),
    });
    await turn(first.r, first.fake, CALLER);
    expect(first.r.snapshot().speaker?.lock).toBe('locked');
    first.r.stream.close();

    const fake = new FakeEmbedder();
    const second = await rig({
      speaker: fake,
      prints: device(keeper, 'device:a'),
      words: v => (v === CALLER ? 'caller words' : 'the video'),
    });
    second.start(chat);
    await second.talk(1_500);
    expect(second.snapshot().speaker?.lock).toBe('locked');
    // The kept print is the caller's: another voice is dropped on the very first turn of the new stream, the caller is sent.
    await turn(second, fake, OTHER, 3_000);
    expect(second.sent).toHaveLength(0);
    expect(second.snapshot().last).toMatchObject({ outcome: 'dropped', code: 'other_speaker' });
    await turn(second, fake, CALLER);
    expect(second.sent).toHaveLength(1);
  });

  test('a new voice-mode session, another device, or a lease that ran out learns afresh', async () => {
    const keeper = new PrintKeeper();
    const now = { at: 0 };
    const first = await started({ prints: device(keeper, 'device:a', now) });
    await turn(first.r, first.fake, CALLER);
    first.r.stream.close();

    const learning = async (prints: ReturnType<typeof device>, session: string): Promise<string | undefined> => {
      const r = await rig({ speaker: new FakeEmbedder(), prints });
      r.start({ ...chat, session });
      await r.talk(1_500);
      const lock = r.snapshot().speaker?.lock;
      r.stream.close();
      return lock;
    };
    expect(await learning(device(keeper, 'device:a', now), 'vm-another-session')).toBe('learning');
    expect(await learning(device(keeper, 'device:b', now), 'vm-test-session')).toBe('learning');
    now.at = PRINT_LEASE_MS + 1;
    expect(await learning(device(keeper, 'device:a', now), 'vm-test-session')).toBe('learning');
  });

  test('a print is taken out of the keep by the stream that uses it, so two streams never share one', () => {
    const keeper = new PrintKeeper();
    const prints = device(keeper, 'device:a');
    const lock = new SpeakerLock();
    prints.put('vm-1', lock);
    expect(prints.take('vm-1')).toBe(lock);
    expect(prints.take('vm-1')).toBeUndefined();
    prints.put(undefined, lock);
    expect(prints.take(undefined)).toBeUndefined();
  });
});
