import { describe, expect, test } from 'bun:test';
import { minutes, seconds } from '@ferretry/std';
import type { VoiceRoom } from '@ferretry/plugin-terminals/contract';
import { fixedClock } from '@ferretry/kernel/testing';
import { HOST_PROGRAMS, type HostProgram } from '../../../daemon/lib/host/protocol.ts';
import {
  AT_THE_EDGE,
  doesNotFit,
  MADE_ROOM,
  TOO_MUCH,
  MODEL_NEEDS,
  RoomKeeper,
  STAYS_OFF,
  OWN_MEMORY,
  STILL_DOWNLOADING,
  type VoiceModel,
} from '../../../daemon/lib/room/room-keeper.ts';

const GB = 1e9;
const HOST = 0.1 * GB;

function world(first: Partial<VoiceRoom> | undefined) {
  const clock = fixedClock();
  const state = {
    room: first,
    pid: undefined as number | undefined,
    asked: [] as (number | undefined)[],
    ended: [] as string[],
    fails: false,
    leaving: undefined as Promise<void> | undefined,
    downloading: false,
    streams: 0,
    /** What the resting voice does when it is asked to make room: absent, there is none. */
    giveWay: undefined as (() => void) | undefined,
    /** Until when it is on its way out. */
    gives: undefined as Promise<void> | undefined,
    askedToGo: 0,
    logged: [] as string[],
    programs: new Set<HostProgram>(HOST_PROGRAMS),
  };
  const keeper = new RoomKeeper({
    clock,
    hostPid: () => state.pid,
    programs: () => state.programs,
    settled: async () => {
      await state.leaving;
      return { downloading: state.downloading };
    },
    room: async pid => {
      state.asked.push(pid);
      if (state.fails) throw new Error('unreadable');
      return state.room === undefined ? undefined : { bytes: 0, cores: 1, hard: true, ...state.room };
    },
    end: sentence => {
      state.ended.push(sentence);
      state.pid = undefined;
    },
    streams: () => state.streams,
    giveWay: async () => {
      state.askedToGo += 1;
      await state.gives;
      state.giveWay?.();
      return state.giveWay !== undefined;
    },
    log: { info: event => void state.logged.push(event) },
  });
  const refusal = async (model: VoiceModel): Promise<string> =>
    await keeper.take(model).then(
      () => 'let in',
      (error: Error & { code?: string }) => `${error.code}: ${error.message}`,
    );
  /** One look a second. */
  const look = async (times: number) => {
    for (let one = 0; one < times; one += 1) {
      await clock.advance(seconds(1));
      await Bun.sleep(0);
    }
  };
  return { clock, state, keeper, refusal, look };
}

describe('before a model is loaded', () => {
  test('it fits with the first program it needs, to the byte, and one byte less is refused in one sentence', async () => {
    const needs = MODEL_NEEDS.google + HOST;
    const w = world({ bytes: needs });
    expect(await w.refusal('google')).toBe('let in');
    const tight = world({ bytes: needs - 1 });
    expect(await tight.refusal('google')).toBe(`no_memory: ${doesNotFit('google', needs, needs - 1)}`);
    expect(doesNotFit('google', 2.3 * GB, 1.2 * GB)).toBe(
      'Voice needs 2.3 GB, 1.2 GB is free. Nothing was started. Stop a ferret, or choose “Google, small” in Settings, Voice, Voice mode: English only, it stays on this computer.',
    );
    // The fast one is the better way for the ear, so it is named first: only when it fits, and only when an Install would take it.
    expect(doesNotFit('google', 2.3 * GB, 1.6 * GB, true)).toBe(
      "Google's listening needs 2.3 GB, 1.6 GB is free. Nothing was started. In Settings, Voice, press Remove, then Install: that brings the fast listening (1.6 GB), also on this computer.",
    );
    // Too little for the fast one, or a person picked Google (then an Install brings Google again): the smaller one.
    for (const other of [doesNotFit('google', 2.3 * GB, 1.5 * GB, true), doesNotFit('google', 2.3 * GB, 1.6 * GB)])
      expect(other).toContain('choose “Google, small”');
    // The smaller one would not fit either: it is not named.
    expect(doesNotFit('google', 2.3 * GB, 1.1 * GB, true)).toEndWith(
      'Stop a ferret you do not need and try again. Dictation can still listen on your own device.',
    );
    // Nothing smaller to choose: only what helps is said.
    expect(doesNotFit('google-small', 1.2 * GB, 0.2 * GB)).toEndWith(
      'Stop a ferret you do not need and try again. Dictation can still listen on your own device.',
    );
  });

  test('two asked at once are never both given the same room, whether the first is loaded already or not', async () => {
    const w = world({ bytes: 1.8 * GB });
    const [hearing, speaking] = await Promise.all([w.refusal('native'), w.refusal('reply-native')]);
    expect(hearing).toBe('let in');
    expect(speaking).toStartWith('no_memory: Voice needs 0.8 GB, 0.2 GB is free.');
    expect(speaking).toEndWith('try again.');

    // Room for both: what the first has already taken of its share is not counted a second time.
    const wide = world({ bytes: 2.5 * GB });
    await wide.keeper.take('native');
    wide.state.pid = 7;
    wide.state.room = { bytes: 1.5 * GB, held: 1 * GB };
    expect(await wide.refusal('reply-native')).toBe('let in');
  });

  test('a model that has only just loaded and one that has grown get the same answer: what it was let in for and does not hold yet is taken', async () => {
    // 6 GiB, the larger Google: 2.3 GB of 2.58 are its own, and speaking needs 0.8.
    const all = Math.floor(6 * 1024 ** 3 * 0.4);
    for (const [held, answer] of [
      [0.1 * GB, 'no_memory'],
      [1.2 * GB, 'no_memory'],
      [2.3 * GB, 'no_memory'],
    ] as const) {
      const w = world({ bytes: all });
      (await w.keeper.take('google'))();
      w.state.pid = 7;
      w.state.room = { bytes: all - held, held };
      expect(await w.refusal('reply-native')).toStartWith(`${answer}: Voice needs 0.8 GB, 0.3 GB is free.`);
    }
    // One that grew past what it was let in for counts with what it holds, and nothing is counted twice.
    const grown = world({ bytes: 3.4 * GB });
    (await grown.keeper.take('google'))();
    grown.state.pid = 7;
    grown.state.room = { bytes: 0.8 * GB, held: 2.6 * GB };
    expect(await grown.refusal('reply-native')).toBe('let in');
    grown.state.room = { bytes: 0.8 * GB - 1, held: 2.6 * GB + 1 };
    expect(await grown.refusal('reply-native')).toStartWith('no_memory: ');
  });

  test('what voice itself holds is said as that, and never as a ferret to stop', async () => {
    const left = async (room: Partial<VoiceRoom>, model: VoiceModel): Promise<string> => {
      const w = world({ bytes: 4 * GB });
      (await w.keeper.take('google-small'))();
      w.state.pid = 7;
      w.state.room = room;
      return await w.refusal(model);
    };
    // 1.1 GB are asked for. The host's own 0.1 is no leftover, so 0.4 of what it holds is, to the byte.
    expect(await left({ bytes: 0.7 * GB, held: 0.5 * GB }, 'google-small')).toBe(`no_memory: ${OWN_MEMORY}`);
    expect(OWN_MEMORY).not.toContain('ferret');
    expect(await left({ bytes: 0.7 * GB - 1, held: 0.5 * GB }, 'google-small')).toContain('Stop a ferret');
    // Too little even then, or nobody can say what voice holds, or the ferrets stand at their edge: as before.
    expect(await left({ bytes: 0.7 * GB, held: 0.5 * GB }, 'google')).toContain('Stop a ferret');
    expect(await left({ bytes: 0.7 * GB }, 'google-small')).toContain('Stop a ferret');
    expect(await left({ bytes: 0.7 * GB, held: 0.5 * GB, over: 'ferrets' }, 'google-small')).toBe(
      `no_memory: ${AT_THE_EDGE}`,
    );
  });

  test('a model that was let go is not waited for, one that takes the place of another counts once, and a new voice host begins at nothing', async () => {
    const all = 1.72 * GB;
    const w = world({ bytes: all });
    (await w.keeper.take('reply-native'))();
    w.state.pid = 7;
    w.state.programs = new Set(['opus']);
    w.state.room = { bytes: all - 0.2 * GB, held: 0.2 * GB };
    // Speaking was tested and is gone: hearing has the room. Then hearing again, by the other engine in its place.
    expect(await w.refusal('native')).toBe('let in');
    w.state.programs = new Set(['speech', 'google']);
    expect(await w.refusal('google-small')).toBe('let in');
    // Another process: what the last one was let in for says nothing.
    w.state.pid = undefined;
    w.state.programs = new Set();
    w.state.room = { bytes: all };
    expect(await w.refusal('native')).toBe('let in');
  });

  test('where nobody can say what voice holds, only loads that are under way count', async () => {
    const w = world({ bytes: 2.2 * GB });
    const hearing = await w.keeper.take('native');
    w.state.pid = 7;
    w.state.room = { bytes: 1.5 * GB };
    expect(await w.refusal('reply-native')).toStartWith('no_memory: ');
    hearing();
    expect(await w.refusal('reply-native')).toBe('let in');
  });

  describe('hearing that would fit without a voice that only rests', () => {
    // 6 GiB: 2.58 GB for voice, the reply voice of the last call rests with its 0.8, and the larger Google needs 2.2.
    const ALL = Math.floor(6 * 1024 ** 3 * 0.4);
    const resting = async (left = 0) => {
      const w = world({ bytes: ALL });
      (await w.keeper.take('reply-native'))();
      w.state.pid = 7;
      w.state.programs = new Set(['reply']);
      w.state.room = { bytes: ALL - 0.9 * GB, held: 0.9 * GB };
      w.state.giveWay = () => {
        // With nothing else open its program ends too; `left` is what stays where something is.
        w.state.pid = left === 0 ? undefined : 7;
        w.state.programs = new Set(left === 0 ? [] : ['opus']);
        w.state.room = { bytes: ALL - left, held: left };
      };
      return w;
    };

    test('gets the room at once: the voice leaves, and the call is let in', async () => {
      const w = await resting();
      w.keeper.pressed(true);
      expect(await w.refusal('google')).toBe('let in');
      expect(w.state.askedToGo).toBe(1);
      // Its own stream is open by now, and nobody else's.
      const opened = await resting();
      opened.state.streams = 1;
      opened.keeper.opens(0);
      expect(await opened.refusal('google')).toBe('let in');
      // Whose voice reads is decided after that: the one that left does not fit beside it any more.
      opened.state.pid = 8;
      opened.state.programs = new Set(['google']);
      expect(await opened.refusal('reply-native')).toStartWith('no_memory: ');
      expect(opened.state.askedToGo).toBe(1);
    });

    test('takes nothing from under another call, a dictation or a voice that is tried in Settings, and says that voice needs a few minutes', async () => {
      for (const open of [
        // A second device presses while one is open: before its stream is there, and after.
        (w: Awaited<ReturnType<typeof resting>>) => {
          w.state.streams = 1;
          w.keeper.pressed(true);
        },
        (w: Awaited<ReturnType<typeof resting>>) => {
          w.state.streams = 2;
          w.keeper.opens(1);
        },
        // A call that has been open for a while uses its voice itself.
        async (w: Awaited<ReturnType<typeof resting>>) => {
          w.state.streams = 1;
          w.keeper.opens(0);
          await w.clock.advance(seconds(15));
        },
      ]) {
        const w = await resting();
        await open(w);
        expect(await w.refusal('google')).toBe(`no_memory: ${OWN_MEMORY}`);
        expect(w.state.askedToGo).toBe(0);
      }
      // The other one ended before hearing was asked for: nobody is left to take it from.
      const alone = await resting();
      alone.state.streams = 1;
      alone.keeper.pressed(true);
      alone.state.streams = 0;
      expect(await alone.refusal('google')).toBe('let in');
    });

    test('asks once: where the voice does not leave, or leaves too much behind, the call is refused and no ferret is blamed', async () => {
      const stays = await resting();
      stays.state.giveWay = undefined;
      expect(await stays.refusal('google')).toBe(`no_memory: ${OWN_MEMORY}`);
      expect(stays.state.askedToGo).toBe(1);
      const behind = await resting(0.5 * GB);
      expect(await behind.refusal('google')).toBe(`no_memory: ${OWN_MEMORY}`);
      expect(behind.state.askedToGo).toBe(1);
    });

    test('no voice leaves for nothing: not where hearing would not fit either way, at the edge, during a download, or for speaking', async () => {
      const cases: [VoiceModel, { room?: Partial<VoiceRoom>; downloading?: true }, string][] = [
        ['google', { room: { bytes: 2.3 * GB - 0.9 * GB - 1, held: 0.9 * GB } }, 'Stop a ferret'],
        ['google', { room: { bytes: 1 * GB, held: 1.5 * GB, over: 'ferrets' } }, AT_THE_EDGE],
        ['google', { downloading: true }, STILL_DOWNLOADING],
        ['speaker', { room: { bytes: 0.5 * GB, held: 0.9 * GB } }, 'Stop a ferret'],
      ];
      for (const [model, change, says] of cases) {
        const w = await resting();
        Object.assign(w.state, change);
        expect(await w.refusal(model)).toContain(says);
        expect(w.state.askedToGo).toBe(0);
      }
    });
  });

  describe("an Install's own test", () => {
    const waiting = async (hold: Partial<VoiceRoom>) => {
      const w = world({ bytes: 2.1 * GB });
      const over = await w.keeper.take('reply-native');
      w.state.pid = 7;
      w.state.room = hold;
      const abort = new AbortController();
      const told: boolean[] = [];
      let answer: string | undefined;
      const asked = w.keeper
        .take('native', false, { signal: abort.signal, waits: now => void told.push(now) })
        .then(
          () => 'let in',
          (error: Error) => error.message,
        )
        .then(words => {
          answer = words;
        });
      await w.look(1);
      return { w, over, abort, asked, told, answer: () => answer };
    };
    const FULL = { bytes: 1.3 * GB, held: 0.8 * GB };

    test('waits for the other one to end, and is let in the moment there is room', async () => {
      const t = await waiting(FULL);
      await t.w.look(20);
      expect(t.answer()).toBeUndefined();
      expect(t.told).toEqual([true]);
      t.over();
      t.w.state.programs = new Set();
      t.w.state.room = { bytes: 2 * GB, held: 0.1 * GB };
      await t.w.look(1);
      await t.asked;
      expect(t.answer()).toBe('let in');
      expect(t.told).toEqual([true, false]);
    });

    test('waits a minute and no longer; a Cancel ends it within a second', async () => {
      const long = await waiting(FULL);
      await long.w.look(58);
      expect(long.answer()).toBeUndefined();
      await long.w.look(2);
      await long.asked;
      // Only voice's own memory was in the way: no ferret is blamed.
      expect(long.answer()).toBe(OWN_MEMORY);
      const stopped = await waiting(FULL);
      stopped.abort.abort();
      await stopped.w.look(1);
      await stopped.asked;
      expect(stopped.answer()).toBe(OWN_MEMORY);
      expect([long.told, stopped.told]).toEqual([
        [true, false],
        [true, false],
      ]);
    });

    test('is refused at once where nothing of voice will give room back', async () => {
      const w = world({ bytes: 1 * GB });
      const told: boolean[] = [];
      const test = { signal: undefined, waits: (now: boolean) => void told.push(now) };
      const answer = await w.keeper.take('native', false, test).catch((error: Error) => error.message);
      expect(told).toEqual([]);
      expect(answer).toStartWith('Voice needs 1.6 GB, 1.0 GB is free.');
    });
  });

  test('a load that is over gives its promise back, and then only the reading counts', async () => {
    const w = world({ bytes: 1.7 * GB });
    const over = await w.keeper.take('native');
    w.state.pid = 7;
    over();
    w.state.room = { bytes: 0.8 * GB };
    expect(await w.refusal('reply-native')).toBe('let in');
  });

  test('at the soft edge nothing starts, however much is left below it, and the sentence names the edge, not a number', async () => {
    const full = world({ bytes: 9 * GB, over: 'ferrets' });
    expect(await full.refusal('google')).toBe(`no_memory: ${AT_THE_EDGE}`);
  });

  test('a program that is still ending is waited for: the memory it gives back is not missing for the call right behind it', async () => {
    const w = world({ bytes: 0.2 * GB });
    const gone = Promise.withResolvers<void>();
    w.state.leaving = gone.promise;
    const answer = w.refusal('native');
    await Bun.sleep(0);
    expect(w.state.asked).toEqual([]);
    w.state.room = { bytes: 2.4 * GB };
    gone.resolve();
    expect(await answer).toBe('let in');
  });

  test('a download that outlasts the wait is the reason said, but only when it does not fit, and the ferrets come first', async () => {
    const w = world({ bytes: 0.2 * GB });
    w.state.downloading = true;
    expect(await w.refusal('native')).toBe(`no_memory: ${STILL_DOWNLOADING}`);
    w.state.room = { bytes: 9 * GB, over: 'ferrets' };
    expect(await w.refusal('native')).toBe(`no_memory: ${AT_THE_EDGE}`);
    w.state.room = { bytes: 9 * GB };
    expect(await w.refusal('native')).toBe('let in');
  });

  test('the voice lock comes last: it never takes what hearing and speaking of the call still need, whichever asks first', async () => {
    const all = MODEL_NEEDS.native + MODEL_NEEDS['reply-native'] + MODEL_NEEDS.speaker + HOST;
    // A little less than all of it: the lock asks first and is refused, and the call hears and speaks.
    const tight = world({ bytes: all - 1 });
    expect(await tight.refusal('speaker')).toStartWith('no_memory: ');
    expect(await tight.refusal('native')).toBe('let in');
    expect(await tight.refusal('reply-native')).toBe('let in');
    // Room for all of it, the lock first.
    const wide = world({ bytes: all });
    for (const model of ['speaker', 'native', 'reply-native'] as const)
      expect(await wide.refusal(model)).toBe('let in');
    // In the middle of a call that hears and speaks already, only its own part counts.
    const late = world({ bytes: all });
    (await late.keeper.take('native'))();
    late.state.pid = 7;
    (await late.keeper.take('reply-native'))();
    late.state.room = { bytes: MODEL_NEEDS.speaker, held: all - MODEL_NEEDS.speaker };
    expect(await late.refusal('speaker')).toBe('let in');
    // A new program has loaded nothing yet.
    const next = world({ bytes: all });
    for (const model of ['native', 'reply-native'] as const) (await next.keeper.take(model))();
    next.state.room = { bytes: MODEL_NEEDS.speaker + HOST };
    expect(await next.refusal('speaker')).toStartWith('no_memory: ');
  });

  test('a model that has loaded still counts while another one is loading: nobody is given what both of them need', async () => {
    const both = MODEL_NEEDS.google + MODEL_NEEDS['reply-native'] + HOST;
    const w = world({ bytes: both + MODEL_NEEDS.speaker - 1 });
    const hearing = await w.keeper.take('google');
    const speaking = await w.keeper.take('reply-native');
    w.state.pid = 7;
    // Google stands in memory; speaking has only begun, so the reading does not show it yet.
    w.state.room = {
      bytes: MODEL_NEEDS['reply-native'] + MODEL_NEEDS.speaker - 1,
      held: MODEL_NEEDS.google + HOST,
    };
    hearing();
    hearing(); // said twice counts once
    expect(await w.refusal('speaker')).toStartWith('no_memory: ');
    // Speaking stands as well: the reading says it all from here.
    speaking();
    w.state.room = { bytes: MODEL_NEEDS.speaker, held: both };
    expect(await w.refusal('speaker')).toBe('let in');
  });

  test.each([
    [8, ['speaker', 'native', 'reply-native'], []],
    [6, ['native', 'reply-native'], ['speaker']],
    [4, ['native'], ['speaker', 'reply-native']],
  ] as const)(
    'on a computer with %d GiB the lock stays out first, then speaking, and hearing last (40 %% of it is what voice may use)',
    async (gib, fits, out) => {
      for (const order of [
        ['speaker', 'native', 'reply-native'],
        ['native', 'reply-native', 'speaker'],
      ] as const) {
        const w = world({ bytes: Math.floor(gib * 1024 ** 3 * 0.4) });
        const answers = new Map<string, string>();
        for (const model of order) answers.set(model, await w.refusal(model));
        for (const model of fits) expect([model, answers.get(model)]).toEqual([model, 'let in']);
        for (const model of out) expect(answers.get(model)).toStartWith('no_memory: ');
      }
    },
  );

  test('the larger Google hears from 6 GiB on, speaks from 8 and has the lock from 10; on 4 it is refused, and the fast listening is named where an Install brings it', async () => {
    const answers = async (gib: number) => {
      const w = world({ bytes: Math.floor(Math.min(4.5, gib * 0.4) * 1024 ** 3) });
      return [await w.refusal('google'), await w.refusal('reply-native'), await w.refusal('speaker')].map(
        answer => answer === 'let in',
      );
    };
    // The lock leaves room for speaking, which was asked for and did not fit.
    expect(await answers(6)).toEqual([true, false, false]);
    expect(await answers(8)).toEqual([true, true, false]);
    expect(await answers(10)).toEqual([true, true, true]);
    const small = world({ bytes: Math.floor(4 * 0.4 * 1024 ** 3) });
    expect(await small.refusal('google')).toContain(
      'choose “Google, small” in Settings, Voice, Voice mode: English only',
    );
    const told = await small.keeper.take('google', true).catch((error: Error) => error.message);
    expect(told).toContain('press Remove, then Install');
    expect(await small.refusal('google-small')).toBe('let in');
  });

  describe('a call that opens: hearing is answered first, whichever asks first', () => {
    const FOUR = Math.floor(4 * 1024 ** 3 * 0.4);
    const both = async (w: ReturnType<typeof world>) => {
      const speaking = w.refusal('reply-native');
      const lock = w.refusal('speaker');
      await Bun.sleep(0);
      const hearing = w.refusal('native');
      return (await Promise.all([hearing, speaking, lock])).map(answer => answer === 'let in');
    };

    test('on 4 GiB hearing has the room, not speaking; pressed, or a stream that opens by itself again', async () => {
      const pressed = world({ bytes: FOUR });
      pressed.keeper.pressed(true);
      expect(await both(pressed)).toEqual([true, false, false]);
      const again = world({ bytes: FOUR });
      again.state.streams = 1;
      expect(await both(again)).toEqual([true, false, false]);
    });

    test('hearing that never asks holds the others up for five seconds and no longer; outside of a call nobody waits', async () => {
      const w = world({ bytes: FOUR });
      w.keeper.pressed(true);
      let said: string | undefined;
      const speaking = w.refusal('reply-native').then(answer => {
        said = answer;
      });
      await Bun.sleep(0);
      await w.clock.advance(seconds(4));
      await Bun.sleep(0);
      expect(said).toBeUndefined();
      expect(w.state.logged).toEqual([]);
      await w.clock.advance(seconds(1));
      await speaking;
      expect(said).toBe('let in');
      expect(w.state.logged).toEqual(['voice.room.hearing_late']);
      // An Install's own proof, and a voice that is tried in Settings.
      const proof = world({ bytes: FOUR });
      proof.keeper.pressed();
      expect(await proof.refusal('reply-native')).toBe('let in');
    });

    test('in a call that hears already nobody waits', async () => {
      const w = world({ bytes: 9 * GB });
      w.state.streams = 1;
      (await w.keeper.take('native'))();
      w.state.pid = 7;
      expect(await w.refusal('reply-native')).toBe('let in');
      // The same where nobody can say how much there is.
      const blind = world(undefined);
      blind.state.streams = 1;
      (await blind.keeper.take('native'))();
      blind.state.pid = 7;
      expect(await blind.refusal('reply-native')).toBe('let in');
    });

    test('the sound codec of a call waits for that answer, also behind a listening that was let in before and has left', async () => {
      const w = world({ bytes: 9 * GB });
      (await w.keeper.take('google-small'))();
      w.state.pid = 7;
      // Another one was picked: the small one is gone, the reply voice of the last call is still there.
      w.state.programs = new Set(['reply']);
      w.state.streams = 1;
      w.keeper.opens(0);
      let opens = false;
      const codec = w.keeper.hearingAnswered().then(() => {
        opens = true;
      });
      await Bun.sleep(5);
      expect(opens).toBe(false);
      expect(await w.refusal('google')).toBe('let in');
      await codec;
      // Hearing is loaded: the next one that asks does not wait.
      w.state.programs = new Set(['reply', 'google']);
      await w.keeper.hearingAnswered();
    });

    /** Whether the sound codec of a call may open now, without a second going by. */
    const opensNow = async (w: ReturnType<typeof world>): Promise<boolean> => {
      let may = false;
      void w.keeper.hearingAnswered().then(() => {
        may = true;
      });
      await Bun.sleep(5);
      return may;
    };

    test('nobody waits when hearing was let in and its program has no number yet: not the codec, not speaking, not the lock', async () => {
      for (const room of [{ bytes: 9 * GB }, undefined]) {
        const w = world(room);
        w.state.streams = 1;
        const loaded = await w.keeper.take('google');
        expect(await opensNow(w)).toBe(true);
        expect(w.state.logged).toEqual([]);
        // The clock stands still: whoever waited here would wait for good.
        expect(await w.refusal('reply-native')).toBe('let in');
        expect(await w.refusal('speaker')).toBe('let in');
        loaded();
      }
    });

    test('speaking that need not wait is still given only what hearing leaves', async () => {
      const w = world({ bytes: FOUR });
      w.state.streams = 1;
      const loaded = await w.keeper.take('native');
      expect(await w.refusal('reply-native')).toStartWith('no_memory');
      expect(await w.refusal('speaker')).toStartWith('no_memory');
      expect(w.state.logged).toEqual(['voice.room.refused', 'voice.room.refused']);
      loaded();
    });

    test('a hearing that failed to load, was cancelled or lost its program is no answer for the next one', async () => {
      const w = world({ bytes: 9 * GB });
      w.state.streams = 1;
      // Each of the three ends the load, and with it the promise; no program is left.
      (await w.keeper.take('google'))();
      w.state.programs = new Set();
      expect(await opensNow(w)).toBe(false);
      // It was running already when it broke: the number is gone as well.
      const second = await w.keeper.take('google');
      w.state.pid = 7;
      second();
      w.state.pid = undefined;
      expect(await opensNow(w)).toBe(false);
      // What was let into a program that ran before says nothing about the one that comes.
      w.state.pid = 8;
      const old = await w.keeper.take('google');
      w.state.pid = undefined;
      expect(await opensNow(w)).toBe(false);
      old();
    });

    test('while an old voice still leaves for hearing the codec waits, also when the hearing before it is still loading', async () => {
      const w = world({ bytes: 1.7 * GB, held: 0.9 * GB });
      w.state.streams = 1;
      w.keeper.opens(0);
      const first = await w.keeper.take('native');
      const leaves = Promise.withResolvers<void>();
      w.state.giveWay = () => {
        w.state.room = { bytes: 2.6 * GB };
      };
      w.state.gives = leaves.promise;
      const hearing = w.keeper.take('google');
      await Bun.sleep(5);
      expect(await opensNow(w)).toBe(false);
      leaves.resolve();
      const second = await hearing;
      expect(await opensNow(w)).toBe(true);
      first();
      second();
    });

    test('hearing that is refused is an answer too: nobody waits on', async () => {
      const w = world({ bytes: 0 });
      w.state.streams = 1;
      expect(await both(w)).toEqual([false, false, false]);
    });

    test('a used program that a download keeps asks for what the old models leave, once, and forgets what was let into it', async () => {
      const w = world({ bytes: 9 * GB });
      (await w.keeper.take('native'))();
      w.state.pid = 7;
      w.state.downloading = true;
      w.state.streams = 1;
      const left = 0.4 * GB;
      w.state.room = { bytes: MODEL_NEEDS.native + left + MODEL_NEEDS['reply-native'] };
      expect(await both(w)).toEqual([true, true, false]);
      const tight = world({ bytes: 9 * GB });
      (await tight.keeper.take('native'))();
      tight.state.pid = 7;
      tight.state.downloading = true;
      tight.state.streams = 1;
      tight.state.room = { bytes: MODEL_NEEDS.native + left + MODEL_NEEDS['reply-native'] - 1 };
      const speaking = tight.refusal('reply-native');
      const loaded = await tight.keeper.take('native');
      expect(await speaking).toStartWith('no_memory: ');
      loaded();
      // Hearing is in this used program now: speaking that tries again is not held up by it, nor asked for the old models twice.
      tight.state.room = { bytes: MODEL_NEEDS['reply-native'] - 1 };
      expect(await tight.refusal('reply-native')).toStartWith('no_memory: ');
      tight.state.room = { bytes: MODEL_NEEDS['reply-native'] };
      expect(await tight.refusal('reply-native')).toBe('let in');
    });
  });

  test('without Terminals nothing is held back', async () => {
    expect(await world(undefined).refusal('google')).toBe('let in');
  });

  test('a reading that fails holds nothing back: no engine is blamed for it', async () => {
    const w = world({ bytes: 0 });
    w.state.fails = true;
    expect(await w.refusal('google')).toBe('let in');
    w.state.fails = false;
    expect(await w.refusal('google')).toStartWith('no_memory: ');
  });
});

describe('while a model is loaded', () => {
  const running = async () => {
    const w = world({ bytes: 9 * GB });
    const over = await w.keeper.take('google');
    w.state.pid = 7;
    over();
    return w;
  };

  test('voice ends in order once two looks in a row stand at the edge, and one high reading ends nothing', async () => {
    const w = await running();
    w.state.room = { over: 'ferrets' };
    await w.look(1);
    w.state.room = {};
    await w.look(1);
    w.state.room = { over: 'ferrets' };
    await w.look(1);
    expect(w.state.ended).toEqual([]);
    await w.look(1);
    expect(w.state.ended).toEqual([MADE_ROOM]);
    expect(w.state.asked.slice(1)).toEqual([7, 7, 7, 7]);
  });

  test('a reading that fails neither ends voice nor ends the looking', async () => {
    const w = await running();
    w.state.fails = true;
    await w.look(3);
    w.state.fails = false;
    // Over its own limit, without a fence: no ferret to stop would help.
    w.state.room = { over: 'voice' };
    await w.look(2);
    expect(w.state.ended).toEqual([TOO_MUCH]);
  });

  test('nobody looks when no voice host runs, and the next load looks again', async () => {
    const w = await running();
    w.state.pid = undefined;
    await w.look(1);
    expect(w.clock.pending()).toBe(0);
    await w.keeper.take('google');
    expect(w.clock.pending()).toBe(1);
    w.keeper.stop();
    expect(w.clock.pending()).toBe(0);
  });

  test('a load that is still on its way is looked after too', async () => {
    const w = world({ bytes: 9 * GB });
    await w.keeper.take('google');
    await w.look(2);
    expect(w.clock.pending()).toBe(1);
  });
});

describe('after two endings within ten minutes', () => {
  test('voice stays off and says so, until somebody presses it', async () => {
    const w = world({ bytes: 9 * GB });
    w.keeper.endedForMemory();
    expect(await w.refusal('google')).toBe('let in');
    await w.clock.advance(minutes(9));
    w.keeper.endedForMemory();
    expect(await w.refusal('google')).toBe(`no_memory: ${STAYS_OFF}`);
    w.keeper.pressed();
    expect(await w.refusal('google')).toBe('let in');
    // The press forgot the two: one more ending does not turn it off again.
    w.keeper.endedForMemory();
    expect(await w.refusal('reply-native')).toBe('let in');
  });

  test('a download starts no voice program either, until somebody presses', async () => {
    const w = world({ bytes: 9 * GB });
    const download = async () =>
      await w.keeper.download().then(
        () => 'may',
        (error: Error & { code?: string }) => `${error.code}: ${error.message}`,
      );
    w.keeper.endedForMemory();
    expect(await download()).toBe('may');
    w.keeper.endedForMemory();
    expect(await download()).toBe(`no_memory: ${STAYS_OFF}`);
    w.keeper.pressed();
    expect(await download()).toBe('may');
    // Nor at the ferrets' edge. A reading that fails holds nothing back.
    w.state.room = { bytes: 9 * GB, over: 'ferrets' };
    expect(await download()).toBe(`no_memory: ${AT_THE_EDGE}`);
    w.state.fails = true;
    expect(await download()).toBe('may');
  });

  test('two that lie further apart do not', async () => {
    const w = world({ bytes: 9 * GB });
    w.keeper.endedForMemory();
    await w.clock.advance(minutes(10));
    w.keeper.endedForMemory();
    expect(await w.refusal('google')).toBe('let in');
  });
});
