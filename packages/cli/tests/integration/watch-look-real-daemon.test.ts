import { afterAll, beforeAll, describe, expect, it, setDefaultTimeout } from 'bun:test';
import { ASKS, lookWorld } from './support/look-world.ts';

/** A LOOK AT A FILE STARTS BY ITSELF over a real daemon with the real `fy`, and the daemon really makes the checks. What asks: `watch-look-asks-real-daemon.test.ts`. */
setDefaultTimeout(150_000);
let world: Awaited<ReturnType<typeof lookWorld>>;
beforeAll(async () => {
  world = await lookWorld();
});
afterAll(async () => await world?.dispose());

describe('a watch of a ferret that may not run anything unasked', () => {
  it('looks at a file of its own folder at once, and never reads a secret behind a plain name', async () => {
    const [file, link] = await Promise.all([
      world.start(ASKS, 'The fountain in the garden', 'file', 'logs/shop.txt'),
      world.start(ASKS, 'The lamps by the gate', 'file', 'logs/plain.txt'),
    ]);
    expect(file.last).toStartWith('WATCHING until ');
    expect(link.last).toStartWith('WATCHING until ');
    const [read, refused] = await Promise.all([world.checked(file.task), world.checked(link.task)]);
    expect(read.stats).toMatchObject({ failuresInARow: 0 });
    expect(refused.stats.failuresInARow).toBeGreaterThan(0);
    expect(JSON.stringify(refused)).not.toContain('SHOP');
  });
});
