import { describe, expect, test } from 'bun:test';
import { encodeClaimFrame } from '../../../contract/index.ts';
import type { FerretNow } from '../../../daemon/lib/stream/ferret-now.ts';
import { chat, rig } from '../../support/daemon/speaker-rig.ts';
import { uplink } from '../../support/daemon/stream-codec.ts';

/**
 * A TURN THAT IS ONLY A NOISE, SAID IN SILENCE. "Um" and a nod to a ferret that works used to be sent as messages. Now they wait for the
 * words that follow; none come: they stay unsent, shown with "That was me". Everything that may be an answer goes at once.
 */
async function call(ferret: FerretNow | Error, options: { sendAll?: boolean; purpose?: 'chat' | 'dictate' } = {}) {
  let heard = '';
  const asked: string[] = [];
  const r = await rig({
    words: () => heard,
    shortWords: {
      sendAll: () => options.sendAll === true,
      ferret: async id => {
        asked.push(id);
        if (ferret instanceof Error) throw ferret;
        return ferret;
      },
    },
  });
  r.start({ ...chat, speaker: 'off', style: 'quick', purpose: options.purpose ?? 'chat' });
  await r.talk(1_500);
  return {
    r,
    asked,
    /** Says `words` and stops talking long enough for the turn to end, not for the hold to run out. */
    say: async (words: string): Promise<void> => {
      heard = words;
      await r.talk(1_000, true);
      await r.talk(1_000);
    },
    /** What arrived, without the marks in front of a spoken turn. */
    sent: () => r.sent.map(message => message.replace(/^.*\(voice\) /su, '')),
  };
}
const UNSENT = { outcome: 'dropped', code: 'speaker_unsure' };

describe('a turn that is only a noise, said in silence', () => {
  for (const words of ['Yes.', 'Yeah.', 'No.', 'Wait.', 'A.', '7', 'Ship it.', 'Okay, do it.', 'Right?', 'ja'])
    test(`"${words}" goes at once, also while the ferret works`, async () => {
      const c = await call('works');
      await c.say(words);
      expect(c.sent()).toHaveLength(1);
      expect(c.sent()[0]).toContain(words);
    });

  test('"Stop." goes at once as the stop it is', async () => {
    const c = await call('works');
    await c.say('Stop.');
    expect(c.r.sent).toHaveLength(1);
    expect(c.r.sent[0]).toContain('the person stopped you');
  });

  for (const words of ['Okay.', 'Got it.', 'B.'])
    for (const ferret of ['waits', 'unknown'] as const)
      test(`"${words}" goes at once when the ferret ${ferret === 'waits' ? 'waits' : 'may be doing anything'}`, async () => {
        const c = await call(ferret);
        await c.say(words);
        expect(c.sent()).toEqual([words]);
        expect(c.asked).toEqual(['fer-1']);
      });

  test('"Okay." while the ferret works: not sent, shown when nothing follows, and "That was me" sends it once', async () => {
    const c = await call('works');
    await c.say('Okay.');
    expect(c.sent()).toEqual([]);
    expect(c.r.snapshot().last?.outcome).not.toBe('dropped'); // it still waits
    await c.r.talk(4_000);
    const last = c.r.snapshot().last;
    expect(last).toMatchObject(UNSENT);
    expect(c.sent()).toEqual([]);
    for (let press = 0; press < 2; press += 1) {
      c.r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: last?.turn ?? -1 }));
      await c.r.talk(400);
    }
    expect(c.sent()).toEqual(['Okay.']);
  });

  test('"Um." is not sent whatever the ferret does, and the ferret is not even asked about', async () => {
    const c = await call('waits');
    await c.say('Um.');
    await c.r.talk(4_000);
    expect(c.sent()).toEqual([]);
    expect(c.r.snapshot().last).toMatchObject(UNSENT);
    expect(c.asked).toEqual([]);
  });

  test('the words that follow in time take the noise with them: one message', async () => {
    const c = await call('works');
    await c.say('Um.');
    await c.say('Okay.');
    await c.say('fix the login');
    expect(c.sent()).toHaveLength(1);
    expect(c.sent()[0]).toMatch(/^Um\. Okay\. fix the login/u);
    await c.r.talk(4_000);
    expect(c.sent()).toHaveLength(1);
  });

  test('a cut-off letter while the ferret works is not sent, not joined, and can still be sent by hand', async () => {
    const c = await call('works');
    await c.say('S.');
    const last = c.r.snapshot().last;
    expect(last).toMatchObject(UNSENT); // at once: it waits for nothing
    await c.say('fix the login');
    expect(c.sent()).toEqual(['fix the login']);
    c.r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: last?.turn ?? -1 }));
    await c.r.talk(400);
    expect(c.sent()).toEqual(['fix the login', 'S.']);
  });

  test('an answer goes at once whatever is written after it, and takes a noise held before it along', async () => {
    const c = await call('waits');
    await c.say('Okay,');
    expect(c.sent()).toEqual(['Okay,']);
    await c.say('Um.');
    await c.say('A.');
    await c.say('Um.');
    await c.say('B.');
    expect(c.sent()).toEqual(['Okay,', 'Um. A.', 'Um. B.']);
  });

  test('noises that never end are not collected without a limit, and are never sent for being long', async () => {
    const c = await call('works');
    const long = 'um '.repeat(700).trim(); // two of them are more than what may be kept
    await c.say(long);
    expect(c.r.snapshot().last?.outcome).not.toBe('dropped');
    await c.say(long);
    const last = c.r.snapshot().last;
    expect(last).toMatchObject({ ...UNSENT, turn: 2 }); // at once, not after the wait
    expect(c.sent()).toEqual([]);
    c.r.stream.fromClient(encodeClaimFrame({ t: 'claim', turn: 2 }));
    await c.r.talk(400);
    expect(c.sent()).toHaveLength(1);
    await c.say('Oh.'); // a new chain begins, and waits
    expect(c.r.snapshot().last?.outcome).not.toBe('dropped');
  });

  test('a nod the person mutes after waits for nothing: unsent at once', async () => {
    const c = await call('works');
    await c.say('Okay.');
    await c.r.clock.advance(40);
    c.r.stream.fromClient(uplink('clean', { control: 'muted' }));
    await c.r.talk(800); // a few ticks; the wait itself would go on for two seconds more
    expect(c.r.snapshot().last).toMatchObject(UNSENT);
    expect(c.sent()).toEqual([]);
  });

  test('a ferret that cannot be asked about costs no word: it is sent, and the call goes on', async () => {
    const c = await call(new Error('no answer'));
    await c.say('Okay.');
    await c.say('S.');
    await c.say('fix the login');
    expect(c.sent()).toEqual(['Okay.', 'S.', 'fix the login']);
  });

  test('a noise that carries on an unfinished sentence belongs to it', async () => {
    const c = await call('works');
    await c.say('Our budget is');
    await c.say('okay');
    expect(c.sent()).toEqual(['Our budget is okay']);
  });

  test('a call that ends while a noise waits offers nothing back and sends nothing', async () => {
    const c = await call('works');
    await c.say('Okay.');
    c.r.stream.close();
    await c.r.talk(4_000);
    expect(c.sent()).toEqual([]);
  });

  test('"Send short words too" on: every word is sent, and the ferret is never asked about', async () => {
    const c = await call('works', { sendAll: true });
    await c.say('Okay.');
    await c.say('S.');
    await c.say('Oh.');
    expect(c.sent()).toEqual(['Okay.', 'S.', 'Oh.']);
    expect(c.asked).toEqual([]);
  });

  test('dictation is never judged: every word stays', async () => {
    const c = await call('works', { purpose: 'dictate' });
    await c.say('Okay.');
    expect(c.asked).toEqual([]);
    expect(c.r.logs.filter(line => line.message === 'voice.stream.lone')).toEqual([]);
  });

  test('the log counts how often it acts, in kinds and numbers, never a word', async () => {
    const c = await call('works');
    await c.say('Got it.');
    await c.r.talk(4_000);
    await c.say('S.');
    const lines = c.r.logs.filter(line => line.message === 'voice.stream.lone').map(line => line.fields);
    expect(lines).toEqual([
      { stream: 'spk123', turn: 1, kind: 'nod', did: 'hold', acted: 1, ferret: 'works' },
      { stream: 'spk123', turn: 2, kind: 'letter', did: 'drop', acted: 2, ferret: 'works' },
    ]);
    expect(JSON.stringify(lines)).not.toMatch(/got it/iu);
  });
});
