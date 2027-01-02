import { describe, expect, test } from 'bun:test';
import { COMMAND_OUTPUT_MAX_BYTES } from '../../../contract/command-wire.ts';
import { commandWorker, runFrame, yesFrame } from '../../support/command-worker.ts';
import { slowSession } from '../../support/slow-session.ts';

/** A LIVE TERMINAL BESIDE WHAT ELSE USES A SLOW LINK, over every layer that can hold something back. Channel 1 is the terminal. */
const SLOW = 40_000;
const FAST = 50_000_000;
/** The window of records and what may wait above it, some forty, are four seconds of this link. */
const SOON_MS = 6_000;

async function beside(bytesPerSecond: number, commands = 1, more = 0) {
  const world = commandWorker();
  const link = slowSession(world, bytesPerSecond);
  link.tell(yesFrame('f1', 60, ['run', 'terminal']));
  await link.wait(1_000);
  link.tell({ t: 'open', ch: 1, id: 'term000000000001', ferret: 'f1', cols: 100, rows: 30 });
  await link.wait(1_000);
  for (let one = 0; one < more; one += 1)
    link.tell({ t: 'open', ch: 20 + one, id: `term00000000010${one}`, ferret: 'f1', cols: 100, rows: 30 });
  await link.wait(1_000);
  for (let one = 0; one < commands; one += 1) link.tell(runFrame({ ch: 2 + one, id: `run000000000000${one}` }));
  await link.wait(1_000);
  const sent = (ch: number): string =>
    Buffer.concat(
      link.heard.flatMap(frame => (frame.t === 'out' && frame.ch === ch ? [Buffer.from(frame.b64, 'base64')] : [])),
    ).toString();
  const [terminal, ...rest] = world.started;
  const [others, ran] = [rest.slice(0, more), rest.slice(more)];
  expect([world.terminals.length, ran.length]).toEqual([1 + more, commands]);
  const seen = async (word: string, within: number): Promise<boolean> => {
    terminal?.say(1, word);
    return await link.until(() => sent(1).endsWith(word), within);
  };
  return { link, others, ran, seen, sent, terminal };
}

describe('a live terminal on a slow link', () => {
  test.each([1, 7])(
    'what is typed there is seen within seconds beside %i command(s) that print without end',
    async commands => {
      const { link, ran, seen } = await beside(SLOW, commands);
      for (const one of ran) for (const fd of [1, 2] as const) one.say(fd, new Uint8Array(COMMAND_OUTPUT_MAX_BYTES));
      await link.wait(8_000);
      for (const word of ['one', 'two', 'three']) {
        expect(await seen(word, SOON_MS)).toBe(true);
      }
    },
  );

  test('terminals that print without end keep no command from its turn', async () => {
    // Two, so that one of them stands in the line at every moment.
    const { link, others, ran, sent, terminal } = await beside(SLOW, 1, 1);
    for (const one of [terminal, ...others]) one?.say(1, new Uint8Array(3_000_000));
    await link.wait(8_000);
    ran[0]?.say(1, 'here I am');
    expect(await link.until(() => sent(2) === 'here I am', SOON_MS)).toBe(true);
  });

  test.each([[['phones']], [['pages']], [['phones', 'pages']]] as const)(
    'beside pictures that never end, of %p: the terminal is seen, and the pictures and a command get on',
    async kinds => {
      const { link, ran, seen, sent } = await beside(SLOW);
      const pictures = kinds.map(kind => {
        const lane = link.lanes.lane(kind);
        const one = { taken: 0 };
        const draw = (): void => {
          for (let taken = -1; taken !== 0; one.taken += taken) taken = lane.write(new Uint8Array(32 * 1024));
        };
        lane.onWritable(draw);
        draw();
        return one;
      });
      ran[0]?.say(1, new Uint8Array(COMMAND_OUTPUT_MAX_BYTES));
      await link.wait(20_000);
      const before = [pictures.map(one => one.taken), sent(2).length] as const;
      for (const word of ['one', 'two', 'three']) {
        expect(await seen(word, SOON_MS + 4_000)).toBe(true);
      }
      for (const [at, one] of pictures.entries()) expect(one.taken).toBeGreaterThan(before[0][at] ?? 0);
      expect(sent(2).length).toBeGreaterThan(before[1]);
    },
  );

  test('the command beside it loses nothing: its whole bound is sent, and what is past it is counted', async () => {
    const { link, ran, sent } = await beside(FAST);
    ran[0]?.say(1, new Uint8Array(COMMAND_OUTPUT_MAX_BYTES + 5));
    ran[0]?.exit({ code: 0 });
    expect(await link.until(() => link.heard.at(-1)?.t === 'ended', 120_000)).toBe(true);
    expect(link.heard.at(-1)).toEqual({ t: 'ended', ch: 2, code: 0, dropped: 5 });
    expect(sent(2)).toHaveLength(COMMAND_OUTPUT_MAX_BYTES);
  });
});
