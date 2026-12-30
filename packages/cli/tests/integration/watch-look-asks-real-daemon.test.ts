import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ASKS, lookWorld, NOT_YET, UNKNOWN } from './support/look-world.ts';

/** A PAGE STARTS BY ITSELF, A COMMAND ONLY UNDER ITS FERRET'S OWN PERMISSION, over a real daemon with the real `fy`. */
setDefaultTimeout(150_000);
let world: Awaited<ReturnType<typeof lookWorld>>;
beforeAll(async () => {
  world = await lookWorld();
});
afterAll(async () => await world?.dispose());

describe('a watch of a ferret that may not run anything unasked', () => {
  it('starts a public page; a secret file, this machine and a command ask, and a command names the restart that helps', async () => {
    const [page, secret, machine, command, unknown] = await Promise.all([
      world.start(ASKS, 'The bakery round the corner', 'http', 'https://example.com/shop'),
      world.start(ASKS, 'The kettle in the kitchen', 'file', '.env'),
      world.start(ASKS, 'The harbour at low tide', 'http', 'http://127.0.0.1:9/shop'),
      world.start(ASKS, 'The library on Sunday', 'command', 'true'),
      world.start(UNKNOWN, 'The meadow after rain', 'command', 'true'),
    ]);
    expect(page.last).toStartWith('WATCHING until ');
    for (const waits of [secret, machine, command, unknown]) expect(waits.last).toBe(NOT_YET);
    // A restart is named only where nobody can say how the ferret was launched.
    const hint = 'Once the ferret was restarted, such a watch starts by itself.';
    expect(command.out).not.toContain(hint);
    expect(unknown.out).toContain(hint);
  });
});
