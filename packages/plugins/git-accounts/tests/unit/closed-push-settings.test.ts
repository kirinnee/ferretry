/** The one file for all ferrets: where it is written, and when none is. */
import { expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import { closedPushSettings } from '../../daemon/features/launch/closed-push-settings.ts';

const many = (count: number) =>
  [
    {
      id: 'p',
      name: 'p',
      path: '/w',
      accounts: ['a'],
      repos: Array.from({ length: count }, (_, n) => ({
        path: `r${String(n)}`,
        remote: `https://github.com/acme/r${String(n)}x`,
      })),
    },
  ] as unknown as readonly ProjectInfo[];

const world = (options: { count?: number; isPrivate?: boolean; exitCode?: number; away?: boolean } = {}) => {
  const written: [string, number][] = [];
  const said: string[] = [];
  const write = closedPushSettings(
    {
      path: '/run/ga',
      isPrivate: async () => options.isPrivate ?? true,
      publish: async (name, text, mode) => void written.push([`${name} ${String(text.includes('acme/r0x'))}`, mode]),
    },
    async () => (options.away === true ? undefined : many(options.count ?? 1)),
    {
      spawn: { run: async () => ({ exitCode: options.exitCode ?? 1, signal: null, stdout: '', stderr: '' }) },
      paths: { home: () => '/home/alex' },
      log: { warn: text => void said.push(text) },
    },
    async () => ({ program: '/usr/bin/git', path: '/usr/bin' }),
  );
  return { write, written, said };
};

test('it is written for its owner alone, and its path is the answer', async () => {
  const { write, written } = world();
  expect(await write()).toBe('/run/ga/closed-pushes.gitconfig');
  expect(written).toEqual([['closed-pushes.gitconfig true', 0o600]]);
});

test('one writer after the other: the list read last lands last', async () => {
  const landed: string[] = [];
  let reads = 0;
  const write = closedPushSettings(
    {
      path: '/run/ga',
      isPrivate: async () => true,
      publish: async (_name, text) => {
        // The first write is the slow one.
        if (landed.length === 0 && reads === 1) await new Promise(resolve => setTimeout(resolve, 20));
        landed.push(/acme\/(r[0-9]+x)"/u.exec(text)?.[1] ?? '');
      },
    },
    async () => {
      reads += 1;
      return [
        {
          id: 'p',
          name: 'p',
          path: '/w',
          accounts: ['a'],
          repos: [{ path: '.', remote: `https://github.com/acme/r${String(reads)}x` }],
        },
      ] as never;
    },
    {
      spawn: { run: async () => ({ exitCode: 1, signal: null, stdout: '', stderr: '' }) },
      paths: { home: () => '/home/alex' },
      log: { warn: () => undefined },
    },
    async () => ({ program: '/usr/bin/git', path: '/usr/bin' }),
  );
  await Promise.all([write(), write()]);
  expect(landed).toEqual(['r1x', 'r2x']);
});

test('too many repositories, a folder others can change, or settings Git cannot read: nothing is written', async () => {
  for (const [options, warned] of [
    [{ count: 300 }, 0],
    [{ isPrivate: false }, 0],
    [{ exitCode: 128 }, 1],
    // Projects is not there to ask: that is not "nothing is linked", and the file that stands stays.
    [{ away: true }, 0],
  ] as const) {
    const { write, written, said } = world(options);
    expect(await write()).toBeUndefined();
    expect([written, said.length]).toEqual([[], warned]);
  }
});
