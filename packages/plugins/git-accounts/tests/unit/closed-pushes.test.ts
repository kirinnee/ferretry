/** The Git settings that close a push to linked repositories, as text. Real git reading them: tests/integration/daemon/above-repositories-real.test.ts. */
import { describe, expect, test } from 'bun:test';
import type { ProjectInfo } from '@ferretry/plugin-projects/contract';
import {
  closedPushes,
  linkedRepositories,
  openTransports,
  type PushRule,
  pushAddress,
} from '../../daemon/lib/closed-pushes.ts';

const project = (extra: Partial<ProjectInfo>): ProjectInfo =>
  ({
    id: 'p',
    name: 'p',
    path: '/w',
    source: 'existing-folder',
    createdAt: '2026-12-26T00:00:00.000Z',
    ...extra,
  }) as ProjectInfo;
const at = (name: string) => `https://github.com/${name}`;

describe('which repositories are linked', () => {
  test('every repository of a project that has an account, an attached one and one with no account of its own included', () => {
    const linked = linkedRepositories(
      [
        project({
          repos: [
            { path: 'a', remote: at('Acme/App'), account: 'pin' },
            { path: 'b', remote: at('acme/web') },
            { path: 'c', remote: 'https://gitlab.com/acme/far' },
            { path: 'd' },
          ],
          extraRepos: [
            {
              path: '/x',
              commonDirectory: '/x/.git',
              addedAt: '2026-12-26T00:00:00.000Z' as never,
              remote: at('acme/tool'),
            },
          ],
        }),
        project({ repos: [{ path: 'e', remote: at('acme/nobodys') }] }),
      ],
      'github.com',
    );
    expect(linked.map(each => each.name)).toEqual(['Acme/App', 'acme/web', 'acme/tool']);
  });

  test('one repository in two projects is one, with every nickname it is written with', () => {
    const accounts = ['a'];
    const linked = linkedRepositories(
      [
        project({ accounts, repos: [{ path: 'a', remote: at('acme/app'), via: 'work' }] }),
        project({
          accounts,
          repos: [
            { path: 'b', remote: at('acme/app'), via: 'work', viaPort: 22 },
            { path: 'c', remote: at('acme/app'), via: 'work' },
          ],
        }),
      ],
      'github.com',
    );
    expect(linked).toEqual([{ name: 'acme/app', nicknames: [{ name: 'work' }, { name: 'work', port: 22 }] }]);
  });
});

test('the person’s own rules: the longest pushInsteadOf, else the longest insteadOf, else the address itself', () => {
  const rules: PushRule[] = [
    { base: 'git@github.com:', prefix: 'https://github.com/', push: false },
    { base: 'work:', prefix: 'https://github.com/acme/', push: false },
    { base: 'push:', prefix: 'gh:', push: true },
    { base: 'pull:', prefix: 'gh:acme/', push: false },
  ];
  expect(pushAddress('https://github.com/acme/app', rules)).toBe('work:app');
  expect(pushAddress('https://github.com/other/app', rules)).toBe('git@github.com:other/app');
  expect(pushAddress('gh:acme/app', rules)).toBe('push:acme/app');
  expect(pushAddress('git@github.com:acme/app', rules)).toBe('git@github.com:acme/app');
});

test('the file opens the transports as the person has them: by name, else theirs for all, else as Git does', () => {
  const open = (transports: [string, string][]) => openTransports({ rules: [], transports: new Map(transports) });
  expect(open([])).toBe(['ssh', 'https', 'http'].map(name => `[protocol "${name}"]\n\tallow = "always"\n`).join(''));
  expect(
    open([
      ['', 'never'],
      ['ssh', 'user'],
    ]),
  ).toContain('[protocol "ssh"]\n\tallow = "user"\n[protocol "https"]\n\tallow = "never"');
});

describe('the settings', () => {
  const settings = (rules: readonly PushRule[] = []) =>
    closedPushes(
      [
        { name: 'acme/app', nicknames: [{ name: 'work', port: 22 }] },
        { name: 'acme/app-two', nicknames: [] },
      ],
      rules,
      'github.com',
    ) ?? '';
  const target = (text: string, prefix: string) =>
    new RegExp(`\\[url "([^\\n]*)"\\]\\n\\tpushInsteadOf = "${RegExp.escape(prefix)}"\\n`, 'u').exec(text)?.[1];

  test('a linked repository whose name begins with another’s is closed as itself, whichever came first', () => {
    for (const [name, prefix] of [
      ['acme/app', 'git@github.com:acme/app'],
      ['acme/app-two', 'git@github.com:acme/app-two'],
    ] as const)
      expect(target(settings(), prefix)).toBe(`/dev/null/start-this-ferret-in-the-own-folder-of/${name}`);
    expect(target(settings(), 'git@github.com:acme/app-')).toBe('git@github.com:acme/app-');
    const turned = closedPushes(
      ['acme/app-two', 'acme/app'].map(name => ({ name, nicknames: [] })),
      [],
      'github.com',
    );
    expect(target(turned ?? '', 'https://github.com/acme/app-two')).toContain('own-folder-of/acme/app-two');
    // A one-letter longer one is the very line the shorter one would give back.
    const next = closedPushes(
      ['acme/app2', 'acme/app'].map(name => ({ name, nicknames: [] })),
      [],
      'github.com',
    );
    expect(target(next ?? '', 'https://github.com/acme/app2')).toContain('own-folder-of/acme/app2');
    for (const nickname of ['work:', 'git@work:'])
      expect(target(settings(), `${nickname}acme/app`)).toContain('own-folder-of/acme/app');
    // The longer names given back start with a dot too, so the address's own end has its own line.
    expect(target(settings(), 'git@github.com:acme/app.git')).toContain('own-folder-of/acme/app.git');
    expect(target(settings(), 'ssh://git@work:22/acme/app.git')).toContain('own-folder-of/acme/app.git');
  });

  test('a short form of the person’s own is closed too, and a longer name behind it is given back as they wrote it', () => {
    const text = settings([{ base: 'git@github.com:acme/', prefix: 'my "own":', push: false }]);
    expect(text).toContain(String.raw`pushInsteadOf = "my \"own\":app"`);
    expect(text).toContain(`[url "git@github.com:acme/app-"]\n${String.raw`	pushInsteadOf = "my \"own\":app-"`}`);
  });

  test('a token in the person’s own rules is written nowhere: the linked one is closed, and a longer name stays closed with it', () => {
    const token = `ghp_${'x'.repeat(36)}`;
    for (const base of [
      `https://octo:${token}@github.com/`,
      `https://${token}@github.com/`,
      `ssh://octo:${token}@github.com/`,
    ])
      for (const rule of [
        { base, prefix: 'https://github.com/', push: false },
        { base: 'https://github.com/', prefix: base, push: false },
      ]) {
        const text = settings([rule]);
        expect(text).not.toContain(token);
        expect(target(text, 'https://github.com/acme/app')).toContain('own-folder-of/acme/app');
        expect(target(text, 'https://github.com/acme/app-')).toBe(
          rule.base === base ? undefined : 'https://github.com/acme/app-',
        );
        expect(target(text, 'git@github.com:acme/app-')).toBe('git@github.com:acme/app-');
      }
  });

  test('two hundred repositories are closed one by one; so many that Git would be slow are not', () => {
    const many = (count: number) =>
      closedPushes(
        Array.from({ length: count }, (_, n) => ({ name: `acme/r${String(n)}x`, nicknames: [] })),
        [],
        'github.com',
      );
    expect(many(200)).toBeString();
    expect(many(215)).toBeUndefined();
    expect(many(0)).toBe('');
  });
});
