import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ASKS, lookWorld, NOT_YET, UNKNOWN } from './support/look-world.ts';

/** A WATCH SIMPLY STARTS for a Claude ferret in any mode, over a real daemon with the real `fy`; the walls of a Codex ferret are the later piece. */
setDefaultTimeout(150_000);
let world: Awaited<ReturnType<typeof lookWorld>>;
let walled: Awaited<ReturnType<typeof lookWorld>>;
beforeAll(async () => {
  world = await lookWorld();
  walled = await lookWorld('codex');
});
afterAll(async () => {
  await world?.dispose();
  await walled?.dispose();
});

describe('a watch of a Claude ferret whose runtime asks before each command', () => {
  it('starts at once, whatever it looks at: its own runtime asked when it typed the command, and nobody is asked again', async () => {
    const [page, secret, machine, command, unknown] = await Promise.all([
      world.start(ASKS, 'The bakery round the corner', 'http', 'https://example.com/shop'),
      world.start(ASKS, 'The kettle in the kitchen', 'file', '.env'),
      world.start(ASKS, 'The harbour at low tide', 'http', 'http://127.0.0.1:9/shop'),
      world.start(ASKS, 'The library on Sunday', 'command', 'true'),
      world.start(UNKNOWN, 'The meadow after rain', 'command', 'true'),
    ]);
    for (const began of [page, secret, machine, command, unknown]) {
      expect(began.last).toStartWith('WATCHING until ');
      expect(began.out).not.toContain('start it again');
    }
  });
});

describe('a watch of a ferret whose runtime has walls', () => {
  it('starts a public page by itself; a secret file, this machine and a command ask the owner as before', async () => {
    const [page, secret, machine, command, unknown] = await Promise.all([
      walled.start(ASKS, 'The bakery round the corner', 'http', 'https://example.com/shop'),
      walled.start(ASKS, 'The kettle in the kitchen', 'file', '.env'),
      walled.start(ASKS, 'The harbour at low tide', 'http', 'http://127.0.0.1:9/shop'),
      walled.start(ASKS, 'The library on Sunday', 'command', 'true'),
      walled.start(UNKNOWN, 'The meadow after rain', 'command', 'true'),
    ]);
    expect(page.last).toStartWith('WATCHING until ');
    for (const waits of [secret, machine, command, unknown]) expect(waits.last).toBe(NOT_YET);
  });
});
