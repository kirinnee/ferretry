import { createLiveActivityHub } from '@ferretry/app';
import type { FerretLiveActivity } from '@ferretry/core-ferrets/contract';
import type { PluginClient } from '@ferretry/kernel/manifest';
import { describe, expect, test } from 'bun:test';
import { startChatCompanions } from '../../../../app/chat/chat-companions.ts';
import { openLiveFerretStream, readLiveFrame } from '../../../../app/chat/live-ferret-stream.ts';

/**
 * A CHAT NOBODY TOUCHES ASKS LESS, AND LEARNS NOTHING LATER: the ferret and what it is stopped on are told by its own stream, so at rest they
 * are asked every 15 seconds; anything that moves, and anything that could not be told or read, brings the three-second beat back.
 */
const BEAT = 3_000;

const chat = (
  ferret: () => Record<string, unknown> | Promise<never> = () => ({}),
  questionShown: () => boolean = () => false,
) => {
  let now = 1_000_000;
  let tick = (): void => {};
  let show = (): void => {};
  let settle: (() => void) | undefined;
  const asked: { readonly what: 'ferret' | 'sends'; readonly at: number }[] = [];
  const start = now;
  let hold: Promise<void> | undefined;
  const control = startChatCompanions({
    api: {
      get: async () => {
        asked.push({ what: 'ferret', at: now - start });
        return { config: { id: 'F1' }, state: { status: 'running' }, ...(await ferret()) } as never;
      },
      sends: async () => {
        asked.push({ what: 'sends', at: now - start });
        await hold;
        return [];
      },
    },
    ferretId: 'F1',
    environment: {
      visible: () => true,
      now: () => now,
      setInterval: beat => {
        tick = beat;
        return 1;
      },
      clearInterval: () => {},
      onVisibility: shown => {
        show = shown;
        return () => {};
      },
      setTimeout: run => {
        settle = run;
        return 1;
      },
      clearTimeout: () => {},
    },
    onSession: () => {},
    questionShown,
    onError: () => {},
  });
  const flush = async (): Promise<void> => {
    for (let turn = 0; turn < 12; turn += 1) await Promise.resolve();
  };
  return {
    control,
    flush,
    show: () => show(),
    settle: () => {
      const run = settle;
      settle = undefined;
      run?.();
    },
    holdSends: (until: Promise<void> | undefined) => {
      hold = until;
    },
    /** Lets `ms` pass beat by beat; `each` runs before every beat. */
    pass: async (ms: number, each: () => void | Promise<void> = () => {}) => {
      await flush();
      for (let gone = 0; gone < ms; gone += BEAT) {
        now += BEAT;
        await each();
        tick();
        await flush();
      }
    },
    at: () => now - start,
    times: (what: 'ferret' | 'sends', from = 0) =>
      asked.filter(each => each.what === what && each.at > from).map(each => each.at),
  };
};

describe('a chat at rest', () => {
  test('asks for its ferret every 15 seconds while the stream is heard, and for its sends on every beat', async () => {
    const quiet = chat();
    await quiet.pass(120_000, quiet.control.heard);
    expect(quiet.times('sends')).toHaveLength(40);
    const rest = quiet.times('ferret', 15_000);
    expect(rest.length).toBeLessThanOrEqual(8);
    const gaps = rest.slice(1).map((at, index) => at - (rest[index] as number));
    expect(Math.max(...gaps)).toBe(15_000);
  });

  test('never rests before the stream was heard, after it is lost, or once it has been silent too long', async () => {
    const never = chat();
    await never.pass(60_000);
    expect(never.times('ferret')).toHaveLength(20);

    const lost = chat();
    await lost.pass(60_000, lost.control.heard);
    lost.control.lost();
    const from = lost.at();
    await lost.pass(30_000);
    expect(lost.times('ferret', from)).toHaveLength(10);

    const silent = chat();
    await silent.pass(60_000, silent.control.heard);
    const last = silent.at();
    await silent.pass(90_000);
    // 35 s after the last word nothing vouches any more: from there on every beat asks.
    expect(silent.times('ferret', last + 36_000)).toHaveLength(18);
  });

  test('a line of the journal is read at once and again on each of the next beats, for a stop is told before it is written', async () => {
    const woken = chat();
    await woken.pass(60_000, woken.control.heard);
    const from = woken.at();
    woken.control.told();
    woken.settle();
    await woken.flush();
    expect(woken.times('ferret', from - 1).filter(at => at === from).length).toBeGreaterThan(0);
    await woken.pass(12_000, woken.control.heard);
    expect(woken.times('ferret', from)).toEqual([3_000, 6_000, 9_000, 12_000].map(ms => from + ms));
  });

  test('a chat that is not at rest asks no more than its beats, however many lines the journal gets', async () => {
    const busy = chat();
    await busy.pass(60_000, async () => {
      busy.control.heard();
      for (let line = 0; line < 5; line += 1) {
        busy.control.told();
        busy.settle();
        await busy.flush();
      }
    });
    expect(busy.times('ferret')).toHaveLength(20);
    expect(busy.times('sends')).toHaveLength(20);
  });

  test('a prompt, a ferret or a question that could not be read keeps the quick beat', async () => {
    for (const answer of [() => ({ promptUnread: true }), () => Promise.reject(new Error('the line went'))]) {
      const unread = chat(answer);
      await unread.pass(60_000, unread.control.heard);
      expect(unread.times('ferret')).toHaveLength(20);
    }
    const question = chat();
    await question.pass(60_000, question.control.heard);
    const from = question.at();
    question.control.stir();
    await question.pass(12_000, question.control.heard);
    expect(question.times('ferret', from)).toHaveLength(4);
  });

  test('while anything stands that a person can press, every beat asks, so it goes as soon as it is answered elsewhere', async () => {
    const standing: Record<string, unknown>[] = [
      { turnState: 'needs-input' },
      { turnState: 'working', permissionRequest: { id: 'p' } },
      { turnState: 'your-turn', harnessDialog: { kind: 'menu' } },
    ];
    for (const state of standing) {
      let stands = true;
      const asks = chat(() => ({ state: { status: 'running', ...(stands ? state : { turnState: 'your-turn' }) } }));
      await asks.pass(60_000, asks.control.heard);
      expect(asks.times('ferret')).toHaveLength(20);
      // Answered in the terminal, and no line of the journal says so: the next beat still finds it gone.
      stands = false;
      const from = asks.at();
      await asks.pass(3_000, asks.control.heard);
      expect(asks.times('ferret', from)).toEqual([from + 3_000]);
    }
    let shown = true;
    const question = chat(undefined, () => shown);
    await question.pass(60_000, question.control.heard);
    expect(question.times('ferret')).toHaveLength(20);
    shown = false;
    await question.pass(60_000, question.control.heard);
    expect(question.times('ferret', 60_000).length).toBeLessThanOrEqual(5);
  });

  test('coming back to the page asks for everything at once, before any beat', async () => {
    const back = chat();
    await back.pass(60_000, back.control.heard);
    const before = { ferret: back.times('ferret').length, sends: back.times('sends').length };
    back.show();
    await back.flush();
    expect({ ferret: back.times('ferret').length, sends: back.times('sends').length }).toEqual({
      ferret: before.ferret + 1,
      sends: before.sends + 1,
    });
  });

  test('coming back to the page asks for the ferret even while a read of the sends alone is on its way', async () => {
    const back = chat();
    await back.pass(33_000, back.control.heard);
    let free = (): void => {};
    back.holdSends(new Promise(resolve => (free = resolve)));
    const from = back.at();
    await back.pass(3_000, back.control.heard);
    expect(back.times('ferret', from)).toEqual([]);
    back.show();
    free();
    await back.flush();
    expect(back.times('ferret', from)).toEqual([from + 3_000]);
  });
});

describe('the stream of a ferret tells its chat to read', () => {
  const event = (sessionId: string): string =>
    JSON.stringify({ kind: 'event', event: { sequence: 4, sessionId, type: 'turn.prompt', data: {} } });

  test('a line of this ferret’s journal is a wake-up, another ferret’s is not', () => {
    expect(readLiveFrame(event('F1'), 'F1')).toEqual({ kind: 'event' });
    expect(readLiveFrame(event('F2'), 'F1')).toEqual({ kind: 'ignored' });
    expect(readLiveFrame(JSON.stringify({ kind: 'event' }), 'F1')).toEqual({ kind: 'ignored' });
  });

  test('a new question is told to the chat at once, and a stream that ends is said to be lost', () => {
    let listeners: { onFrame(data: string): void; onClose(reason: string, code?: number): void } | undefined;
    const client = {
      socket: (_key: string, _params: unknown, given: typeof listeners) => {
        listeners = given;
        return { send: () => undefined, close: () => undefined };
      },
    } as unknown as PluginClient;
    let moved = 0;
    let told = 0;
    let lost = 0;
    const close = openLiveFerretStream(client, 'F1', createLiveActivityHub<FerretLiveActivity>(), {
      transcript: () => (moved += 1),
      draft: () => undefined,
      told: () => (told += 1),
      lost: () => (lost += 1),
    });
    listeners?.onFrame(event('F1'));
    expect({ moved, told, lost }).toEqual({ moved: 0, told: 1, lost: 0 });
    listeners?.onClose('gone', 4403);
    expect({ moved, told, lost }).toEqual({ moved: 0, told: 1, lost: 1 });
    close();
  });
});
