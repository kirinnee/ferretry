/** CORE-70b: the `beforeListen` hooks start together, are named in the boot phase, and a slow one is named in the log. */
import { describe, expect, test } from 'bun:test';
import { type BeforeListenPlugin, runBeforeListenHooks } from '../../../host/before-listen.ts';
import { fixedClock } from '../../../testing/clock.ts';

const logRig = () => {
  const lines: { level: string; message: string; fields?: unknown }[] = [];
  const log = {
    debug: () => {},
    info: (message: string, fields?: unknown) => lines.push({ level: 'info', message, fields }),
    warn: (message: string, fields?: unknown) => lines.push({ level: 'warn', message, fields }),
    error: () => {},
    child: () => log,
  };
  return { lines, log: log as never };
};

const serving = (beforeListen?: (ctx: string) => Promise<void>): BeforeListenPlugin<string> => ({
  status: 'serving',
  half: beforeListen === undefined ? {} : { beforeListen },
});

describe('runBeforeListenHooks', () => {
  test('no hook: no phase is marked and nothing waits', async () => {
    const { log } = logRig();
    const marks: string[] = [];
    await runBeforeListenHooks(
      new Map([['a', 'ctx']]),
      new Map([['a', serving()]]),
      name => marks.push(name),
      fixedClock(),
      log,
    );
    expect(marks).toEqual([]);
  });

  test('a plugin that is not serving is not run', async () => {
    const { log } = logRig();
    const ran: string[] = [];
    await runBeforeListenHooks(
      new Map([['a', 'ctx']]),
      new Map([['a', { ...serving(async () => void ran.push('a')), status: 'damaged' }]]),
      () => {},
      fixedClock(),
      log,
    );
    expect(ran).toEqual([]);
  });

  test('one hook keeps its name in the phase; several share one phase and all have started before any finishes', async () => {
    const { log } = logRig();
    const clock = fixedClock();
    const one: string[] = [];
    await runBeforeListenHooks(
      new Map([['terminals', 'ctx']]),
      new Map([['terminals', serving(async () => {})]]),
      name => one.push(name),
      clock,
      log,
    );
    expect(one).toEqual(['beforeListen:terminals']);

    const many: string[] = [];
    const order: string[] = [];
    let release = (): void => {};
    const gate = new Promise<void>(resolve => (release = resolve));
    const run = runBeforeListenHooks(
      new Map([
        ['a', 'ctx-a'],
        ['b', 'ctx-b'],
      ]),
      new Map([
        [
          'a',
          serving(async ctx => {
            order.push(`start ${ctx}`);
            await gate;
          }),
        ],
        [
          'b',
          serving(async ctx => {
            order.push(`start ${ctx}`);
            release();
          }),
        ],
      ]),
      name => many.push(name),
      clock,
      log,
    );
    await run;
    expect(many).toEqual(['beforeListen']);
    expect(order).toEqual(['start ctx-a', 'start ctx-b']);
  });

  test('a hook that took 250 ms or more is named in the log with how long; a quick one is not', async () => {
    const { log, lines } = logRig();
    const clock = fixedClock();
    let finish = (): void => {};
    const slow = new Promise<void>(resolve => (finish = resolve));
    const run = runBeforeListenHooks(
      new Map([
        ['slow', 'ctx'],
        ['quick', 'ctx'],
      ]),
      new Map([
        ['slow', serving(async () => await slow)],
        ['quick', serving(async () => {})],
      ]),
      () => {},
      clock,
      log,
    );
    await new Promise<void>(resolve => setImmediate(resolve)); // the quick hook is done before time moves
    await clock.advance(300);
    finish();
    await run;
    expect(lines).toEqual([
      { level: 'info', message: 'a beforeListen hook was slow', fields: { plugin: 'slow', tookMs: 300 } },
    ]);
  });
});
