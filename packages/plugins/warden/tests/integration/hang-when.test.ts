import { describe, it } from 'bun:test';
import should from 'should';
import { HANG_RULES as quiet, world } from '../support/ladder-world.ts';

/**
 * WHEN a lead hears of a command that stands still, through the real subsystem and its real judge of long commands. The Warden sweeps every
 * five minutes, a finding is read at a sweep only, and the letter is typed a minute later: each row names the first and the last minute.
 */

const clock = (second: number): string => `${String(Math.floor(second / 60))}m ${String(second % 60)}s`;
const SAYS = 'has written nothing for a long while, and a command it started is still running';
interface Command {
  readonly name: string;
  /** Processor time of the command so far, ms, by the second. */
  readonly cpu: (second: number) => number;
  /** A small program passes at this second, for one look: a status line, a hook. Terminals names the youngest. */
  readonly passes?: (second: number) => boolean;
  /** A younger command that is there from this second on, beside the first: Terminals names it from then. */
  readonly youngerFrom?: number;
  /** The ferret's model writes a line into its transcript at this second. */
  readonly writes?: (second: number) => boolean;
}
const still = (): number => 40;
const works = (second: number): number => second * 100;

/** One ferret waits for one command under its harness's running clock. Gives each letter to its lead, with its minute. */
const watched = async (command: Command, minutes: number, each?: (w: ReturnType<typeof world>) => Promise<void>) => {
  const w = world({ chats: true, config: quiet, refuseWords: true });
  const letters: (readonly [number, string])[] = [];
  for (let second = 0; second < minutes * 60; second += 30) {
    if (command.writes?.(second) === true) w.modelWrote('f1', new Date(w.clock.nowMs()).toISOString());
    const pane = `waiting for the command\n✢ Running… (${clock(second)} · ↓ 1.2k tokens · esc to interrupt)`;
    w.panes.samples.f1 = {
      pane,
      paneHash: pane,
      subprocessAlive: true,
      ...(command.passes?.(second) === true
        ? { subprocessKey: `pid:${String(1000 + second)}`, subprocessName: 'sh', treeCpuMs: 20 }
        : second >= (command.youngerFrom ?? Number.POSITIVE_INFINITY)
          ? { subprocessKey: 'pid:3', subprocessName: 'tail', treeCpuMs: 10 }
          : { subprocessKey: 'pid:2', subprocessName: command.name, treeCpuMs: command.cpu(second) }),
    };
    await w.pass(30);
    const typed = await w.typedTo('boss');
    for (const letter of typed.slice(letters.length)) letters.push([(second + 30) / 60, letter]);
    await each?.(w);
  }
  return { w, letters };
};
const lettersOf = async (command: Command, minutes: number) => (await watched(command, minutes)).letters;

describe('the minute a lead hears of a command that stands still', () => {
  it.each([
    ['a command that does nothing', { name: 'sleep', cpu: still }, 50, 20, 27, 0],
    ['a build that does nothing: first looked at after half an hour', { name: 'cargo', cpu: still }, 60, 30, 37, 0],
    [
      'a command that worked until its first look and then died: at its second look, half an hour later',
      { name: 'sleep', cpu: (second: number) => works(Math.min(second, 15 * 60)) },
      70,
      45,
      52,
      15,
    ],
  ] as const)('should be told once, in time: %s', async (_what, command, minutes, first, last, died) => {
    const letters = await lettersOf(command, minutes);
    should(letters).have.length(1);
    const [minute, letter] = letters[0] ?? [0, ''];
    should(minute).be.within(first, last);
    should(letter).containEql(SAYS);
    // The quiet minutes it names are the true ones: from the last thing that moved, and not from when somebody looked.
    const said = Number(/nothing moving for (\d+)m/u.exec(letter)?.[1]);
    should(said).be.within(minute - died - 3, minute - died);
  });

  it('should count from the younger of two that stand still, which is the one Terminals names: late by as much, never early', async () => {
    const letters = await lettersOf({ name: 'sleep', cpu: still, youngerFrom: 5 * 60 }, 60);
    should(letters).have.length(1);
    should(letters[0]?.[0]).be.within(25, 34);
  });

  it.each([
    ['once, five minutes before the letter', (second: number) => second === 15 * 60],
    ['at every second look', (second: number) => second % 60 === 30],
    ['while the item stands', (second: number) => second >= 40 * 60 && second % 300 === 270],
  ] as const)(
    'should be told at the same minute, as ONE item that stands to the end, while a small program passes: %s',
    async (_what, passes) => {
      let stood = false;
      const { w, letters } = await watched({ name: 'sleep', cpu: still, passes }, 75, async world => {
        const items = (await world.items()).length;
        stood ||= items > 0;
        should(items).equal(stood ? 1 : 0);
      });
      should(letters).have.length(1);
      should(letters[0]?.[0]).be.within(20, 27);
      should(stood).be.true();
      should(await w.everItems()).have.length(1);
      should(await w.buzzes()).equal(1);
    },
  );

  it.each([
    ['a quiet build that works', { name: 'cargo', cpu: works }],
    ['a quiet command that works', { name: 'sh', cpu: works }],
  ] as const)('should never be told: %s', async (_what, command) => {
    should(await lettersOf(command, 100)).eql([]);
  });

  it('should tell nobody anything of a program left running while its ferret works on: a short command and a new line every three minutes', async () => {
    const left = {
      name: 'tail',
      cpu: still,
      passes: (second: number) => second % 180 < 60,
      writes: (second: number) => second % 180 === 0,
    };
    // Long enough for the judge's second, third and fourth look at the program.
    const { w, letters } = await watched(left, 170);
    should(letters).eql([]);
    should(await w.everItems()).eql([]);
  });

  it('should tell once, and not twice, when the ferret stops working and waits for the program it left running', async () => {
    const lastLine = 42 * 60;
    const left = {
      name: 'tail',
      cpu: still,
      writes: (second: number) => second <= lastLine && second % 180 === 0,
    };
    // The judge's second look, at 45, finds the ferret at work; its third, at 105, finds the hang told.
    const { letters } = await watched(left, 120);
    should(letters).have.length(1);
    should(letters[0]?.[0]).be.within(62, 69);
    should(letters[0]?.[1]).containEql(SAYS);
  });
});
