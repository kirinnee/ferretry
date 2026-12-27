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

const world = (options: { count?: number; isPrivate?: boolean; exitCode?: number } = {}) => {
  const written: [string, number][] = [];
  const said: string[] = [];
  const write = closedPushSettings(
    {
      path: '/run/ga',
      isPrivate: async () => options.isPrivate ?? true,
      publish: async (name, text, mode) => void written.push([`${name} ${String(text.includes('acme/r0x'))}`, mode]),
    },
    async () => many(options.count ?? 1),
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

test('too many repositories, a folder others can change, or settings Git cannot read: nothing is written', async () => {
  for (const [options, warned] of [
    [{ count: 300 }, 0],
    [{ isPrivate: false }, 0],
    [{ exitCode: 128 }, 1],
  ] as const) {
    const { write, written, said } = world(options);
    expect(await write()).toBeUndefined();
    expect([written, said.length]).toEqual([[], warned]);
  }
});
