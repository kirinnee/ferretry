/** `fy tag` and `fy ps --tag` through the REAL `fy` and a REAL daemon: a person's tags, a ferret's own, and what neither may do. */
import { afterEach, expect, test } from 'bun:test';
import { bootRealDaemon, type RealDaemon } from '../support/real-daemon.ts';

let daemon: RealDaemon | undefined;
afterEach(async () => {
  await daemon?.dispose();
  daemon = undefined;
});

test('a person tags a ferret, the ferret tags itself, and the list is held to a tag', async () => {
  const running = await bootRealDaemon([
    { id: 'heron', mode: 'interactive' },
    { id: 'wren', mode: 'interactive' },
  ]);
  daemon = running;
  const said = async (actor: string, ...args: string[]) => {
    const ran = await running.fy(actor, [...args, '--json']);
    expect([ran.code, ran.err]).toEqual([0, '']);
    return ran.json;
  };

  expect(await said('owner', 'tag', 'add', 'garden', 'shop', '-s', 'heron')).toEqual({
    id: 'heron',
    tags: ['garden', 'shop'],
    tagsByAgents: [],
  });
  expect(await said('wren', 'tag', 'add', 'night')).toEqual({ id: 'wren', tags: ['night'], tagsByAgents: ['night'] });
  expect(await said('owner', 'tag', 'rm', 'shop', '-s', 'heron')).toMatchObject({ tags: ['garden'] });
  expect(await said('owner', 'tag', 'ls')).toEqual([
    { tag: 'garden', ferrets: ['Heron'] },
    { tag: 'night', ferrets: ['Wren'] },
  ]);
  expect((await said('owner', 'ps', '--tag', 'garden')) as object).toMatchObject([{ id: 'heron' }]);

  // Neither another ferret's tags nor a person's tag on itself.
  for (const args of [
    ['tag', 'add', 'night', '-s', 'heron'],
    ['tag', 'rm', 'garden', '-s', 'heron'],
  ]) {
    const refused = await running.fy('wren', args);
    expect(refused.code).not.toBe(0);
    expect(refused.err).toContain('a ferret acts only on itself and its helpers');
  }
  expect(await said('owner', 'tag', 'add', 'garden', '-s', 'wren')).toMatchObject({ tags: ['night', 'garden'] });
  const kept = await running.fy('wren', ['tag', 'rm', 'garden']);
  expect(kept.code).not.toBe(0);
  expect(kept.err).toContain('only a person takes it away');
  expect(await said('wren', 'tag', 'ls')).toMatchObject({ tags: ['night', 'garden'] });
});
