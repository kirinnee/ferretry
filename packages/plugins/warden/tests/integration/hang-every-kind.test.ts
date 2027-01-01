import { describe, it } from 'bun:test';
import should from 'should';
import { HANG_RULES as quiet, freezes, world } from '../support/ladder-world.ts';

/**
 * A ferret hangs in three ways: frozen, stuck in a command, in a thought that never ends. Each goes the same way up, through the real
 * subsystem: one letter to its lead, ten minutes later ONE item for the owner, also when Ferretry starts again and when the way it
 * hangs changes. Where nobody leads it, the owner has it at once.
 */

type World = ReturnType<typeof world>;
const clock = (second: number): string => `${String(Math.floor(second / 60))}m ${String(second % 60)}s`;
const SCREENS = {
  frozen: () => ({ pane: 'waiting', paneHash: 'waiting', subprocessAlive: false }),
  command: () => ({
    pane: 'waiting',
    paneHash: 'waiting',
    subprocessAlive: true,
    subprocessKey: 'pid:2',
    subprocessName: 'sleep',
    treeCpuMs: 40,
  }),
  thinking: (second: number) => {
    const pane = `✢ Thinking… (${clock(second)} · ↓ 1.2k tokens · esc to interrupt)`;
    return { pane, paneHash: pane, subprocessAlive: false };
  },
} as const;
type Kind = keyof typeof SCREENS;
const SAYS: Readonly<Record<Kind, string>> = {
  frozen: 'does not answer',
  command: 'has written nothing for a long while, and a command it started is still running',
  thinking: 'has been thinking for a long while',
};

/** Time that goes on over every act of a row: the screen is looked at every half minute, the sweep runs every five. */
const looker = (w: World) => {
  let second = 0;
  return async (kind: Kind, minutes: number, each?: () => Promise<void>): Promise<void> => {
    for (const end = second + minutes * 60; second < end; ) {
      w.panes.samples.f1 = SCREENS[kind](second);
      await w.pass(30);
      second += 30;
      if (second % 300 !== 0) continue;
      await w.sweep();
      await each?.();
    }
  };
};
const letterCame = async (w: World, looks: ReturnType<typeof looker>, kind: Kind): Promise<void> => {
  let at = 0;
  for (; at < 90 && (await w.typedTo('boss')).length === 0; at += 5) await looks(kind, 5);
  should(await w.typedTo('boss')).have.length(1);
  should(at).be.within(15, 25);
  should(await w.everItems()).eql([]);
};

describe('a ferret that hangs, in whatever way', () => {
  it.each([
    ['frozen', false],
    ['frozen', true],
    ['command', false],
    ['command', true],
    ['thinking', false],
    ['thinking', true],
  ] as const)(
    'should be one letter to its lead first and then ONE item: %s (restart between: %p)',
    async (kind, restart) => {
      const w = world({ chats: true, config: quiet, refuseWords: true });
      const looks = looker(w);
      if (kind === 'frozen') await freezes(w);
      await letterCame(w, looks, kind);
      const [letter] = await w.typedTo('boss');
      should(letter).containEql(SAYS[kind]);
      if (restart) w.restart();
      await looks(kind, 20);
      should(await w.items()).have.length(1);
      // Long enough for the word about a long command, which is for leads alone: its lead has that command already.
      await looks(kind, 60, async () => void should(await w.items()).have.length(1));
      should(await w.everItems()).have.length(1);
      should(await w.typedTo('boss')).have.length(1);
      should(await w.buzzes()).equal(1);
    },
  );

  it.each([
    ['command', 'frozen'],
    ['thinking', 'frozen'],
    ['command', 'thinking'],
  ] as const)('should stay one letter and ONE item when the way it hangs changes: %s, then %s', async (first, then) => {
    const w = world({ chats: true, config: quiet, refuseWords: true });
    const looks = looker(w);
    await letterCame(w, looks, first);
    await looks(then, 60);
    should(await w.items()).have.length(1);
    should(await w.everItems()).have.length(1);
    should(await w.typedTo('boss')).have.length(1);
    should(await w.buzzes()).equal(1);
  });

  it.each([
    ['while the first item stands: one alert for both', false, 1],
    ['after the owner put the first away: an alert of its own', true, 2],
  ] as const)('should be two items when a second one hangs a few minutes later, %s', async (_what, putAway, alerts) => {
    const w = world({ chats: true, config: quiet, refuseWords: true, second: true });
    const still = (pane: string) => ({ pane, paneHash: pane, subprocessAlive: false });
    let second = 0;
    const until = async (items: number): Promise<void> => {
      for (let look = 0; look < 180 && (await w.everItems()).length < items; look += 1) {
        // The second one works five minutes longer than the first: its model still writes. A screen that changes once is no such sign.
        if (second <= 300) {
          w.panes.samples.f2 = still(`reading file ${String(second)}`);
          w.modelWrote('f2', new Date(w.clock.nowMs()).toISOString());
        } else w.panes.samples.f2 = still('waiting');
        await w.pass(30);
        second += 30;
        if (second % 300 === 0) await w.sweep();
      }
      should(await w.everItems()).have.length(items);
    };
    await until(1);
    should(await w.buzzes()).equal(1);
    const came = second;
    if (putAway) await w.gotIt();
    await until(2);
    // Each has a clock of its own: the letter about the second one came as much later as its item.
    should(second - came).equal(300);
    should(await w.typedTo('boss')).have.length(2);
    should(await w.items()).have.length(putAway ? 1 : 2);
    should(await w.buzzes()).equal(alerts);
  });

  it('should tell of a silent command under a running clock as a command, and never of one that prints', async () => {
    const under = (second: number, says: string) => {
      const pane = `${says}\n✢ Running… (${clock(second)} · ↓ 1.2k tokens · esc to interrupt)`;
      return { ...SCREENS.command(), pane, paneHash: pane };
    };
    const run = async (says: (second: number) => string) => {
      const w = world({ chats: true, config: quiet, refuseWords: true });
      for (let second = 0; second < 50 * 60; second += 30) {
        w.panes.samples.f1 = under(second, says(second));
        await w.pass(30);
        if ((second + 30) % 300 === 0) await w.sweep();
      }
      return await w.typedTo('boss');
    };
    // A build without a word, and as well a thought that hangs while a server it started runs in the background: told, once.
    const told = await run(() => 'building');
    should(told).have.length(1);
    const silent = told.join('\n');
    should(silent).containEql(SAYS.command);
    should(silent).not.containEql(SAYS.thinking);
    const printed = await run(
      second => `compiled file ${'abcdefghij'[(second / 30) % 10] ?? ''} of the ${String(second)} parts`,
    );
    const prints = printed.join('\n');
    should(prints).not.containEql(SAYS.command);
    should(prints).not.containEql(SAYS.thinking);
  });

  it.each(['command', 'thinking'] as const)(
    'should go to the owner at once, as ONE item, where nobody leads it: %s',
    async kind => {
      const w = world({ lead: false, config: quiet });
      const looks = looker(w);
      for (let at = 0; at < 90 && (await w.items()).length === 0; at += 5) await looks(kind, 5);
      await looks(kind, 30, async () => void should(await w.items()).have.length(1));
      should(await w.everItems()).have.length(1);
      should(await w.buzzes()).equal(1);
    },
  );
});
