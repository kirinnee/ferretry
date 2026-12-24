import { describe, expect, test } from 'bun:test';
import type { Instant } from '@ferretry/std';
import { behindSentence, healsByItself, momentWords, reasonWords } from '../../contract/lock-lag-words.ts';
import { lockBehind } from '../../daemon/lib/lock-lag.ts';
import type { ShellItem, ShellLock } from '../../contract/index.ts';
import { HASH_A, HASH_B, REV_A, REV_B } from './support.ts';

const nixpkgs = { rev: REV_A, narHash: HASH_A };
const packagesLock = (packages: string[], pkgs = nixpkgs, floating = false): ShellLock =>
  ({
    format: 1,
    name: 'web',
    source: { kind: 'packages', packages, nixpkgs: pkgs },
    resolvedAt: '2026-12-23T17:12:00.000Z' as Instant,
    floating,
  }) as ShellLock;
const flakeLock = (ref: string, rev = REV_A, floating = false): ShellLock =>
  ({
    format: 1,
    name: 'web',
    source: { kind: 'flake', ref, rev, narHash: HASH_A },
    resolvedAt: '2026-12-23T17:12:00.000Z' as Instant,
    floating,
  }) as ShellLock;
const item = (rest: Partial<ShellItem>): ShellItem => ({ floating: false, ...rest }) as ShellItem;

describe('a lock that is behind its file, judged without the network', () => {
  test('a package list: another list is behind, the same list in another order is not', () => {
    expect(lockBehind(item({ packages: ['hello', 'jq'], nixpkgs }), packagesLock(['hello']))).toBe(true);
    expect(lockBehind(item({ packages: ['jq', 'hello'], nixpkgs }), packagesLock(['hello', 'jq']))).toBe(false);
    expect(lockBehind(item({ packages: ['hello'], nixpkgs }), packagesLock(['hello']))).toBe(false);
  });

  test('the nixpkgs counts only when the item names one', () => {
    const other = { rev: REV_B, narHash: HASH_B };
    expect(lockBehind(item({ packages: ['hello'], nixpkgs: other }), packagesLock(['hello']))).toBe(true);
    expect(
      lockBehind(item({ packages: ['hello'], nixpkgs: { rev: REV_A, narHash: HASH_B } }), packagesLock(['hello'])),
    ).toBe(true);
    expect(lockBehind(item({ packages: ['hello'] }), packagesLock(['hello'], other))).toBe(false);
  });

  test('a package list against a flake lock (or the other way) is behind, and so is another floating flag', () => {
    expect(lockBehind(item({ packages: ['hello'], nixpkgs }), flakeLock('github:me/shells'))).toBe(true);
    expect(lockBehind(item({ flake: `github:me/shells/${REV_A}#web` }), packagesLock(['hello']))).toBe(true);
    expect(lockBehind(item({ packages: ['hello'], nixpkgs, floating: true }), packagesLock(['hello']))).toBe(true);
  });

  test('a flake: the same address, attribute and pinned revision is not behind, however nix spelled its url', () => {
    const ref = `github:me/shells/${REV_A}?narHash=sha256-x#web`;
    expect(lockBehind(item({ flake: `github:me/shells/${REV_A}#web` }), flakeLock(ref))).toBe(false);
    expect(lockBehind(item({ flake: `github:me/shells?rev=${REV_A}#web` }), flakeLock(ref))).toBe(false);
  });

  test('a flake: another attribute, another address or another pinned revision is behind', () => {
    const ref = `github:me/shells/${REV_A}?narHash=sha256-x#web`;
    expect(lockBehind(item({ flake: `github:me/shells/${REV_A}#db` }), flakeLock(ref))).toBe(true);
    expect(lockBehind(item({ flake: `github:me/other/${REV_A}#web` }), flakeLock(ref))).toBe(true);
    expect(lockBehind(item({ flake: `github:me/shells/${REV_B}#web` }), flakeLock(ref))).toBe(true);
    expect(lockBehind(item({ flake: `github:me/shells?rev=${REV_B}#web` }), flakeLock(ref))).toBe(true);
  });

  test('an address nix spells another way once it is locked (as real nix 2.35.6 did) is never behind by itself', () => {
    const hub = 'https://api.flakehub.com/f/pinned/x/nixpkgs-weekly/0.1/source.tar.gz?narHash=sha256-x#hello';
    const spellings: readonly (readonly [string, string])[] = [
      ['nixpkgs#hello', hub],
      ['flake:nixpkgs#hello', hub],
      ['https://nixos.org/channels/nixos-unstable/nixexprs.tar.xz#hello', hub],
      ['github:me/shells/main#web', `github:me/shells/${REV_A}?narHash=sha256-x#web`],
      ['github:me/shells?ref=main#web', `github:me/shells/${REV_A}#web`],
      ['github:me/shells?dir=docs#web', `github:me/shells/${REV_A}?dir=docs&narHash=sha256-x#web`],
      [
        'git+https://git.example/me/shells#web',
        `git+https://git.example/me/shells?ref=refs/heads/main&rev=${REV_A}#web`,
      ],
      [
        'git+https://git.example/me/shells?ref=main',
        `git+https://git.example/me/shells?ref=refs/heads/main&rev=${REV_A}`,
      ],
    ];
    for (const [written, locked] of spellings)
      expect([written, lockBehind(item({ flake: written, floating: true }), flakeLock(locked, REV_A, true))]).toEqual([
        written,
        false,
      ]);
  });

  test('another folder or another branch, where the lock can tell it, is behind', () => {
    const git = `git+https://git.example/me/shells?dir=a&ref=refs/heads/main&rev=${REV_A}#web`;
    const behind = (flake: string, lock: string): boolean =>
      lockBehind(item({ flake, floating: true }), flakeLock(lock, REV_A, true));
    expect(behind('git+https://git.example/me/shells?dir=a&ref=main#web', git)).toBe(false);
    expect(behind('git+https://git.example/me/shells?dir=b&ref=main#web', git)).toBe(true);
    expect(behind('git+https://git.example/me/shells?dir=a&ref=dev#web', git)).toBe(true);
    expect(behind('git+https://git.example/me/other?dir=a#web', git)).toBe(true);
    expect(behind('github:me/shells?dir=docs#web', `github:me/shells/${REV_A}#web`)).toBe(true);
    expect(behind('github:me/shells#web', git)).toBe(true);
  });

  test('a relock the owner allowed leaves approvedHash newer than the lock: behind; the same hash is not', () => {
    const ref = `github:me/shells/${REV_A}?narHash=sha256-x#web`;
    expect(
      lockBehind(
        item({ flake: 'github:me/shells#web', floating: true, approvedHash: HASH_B }),
        flakeLock(ref, REV_A, true),
      ),
    ).toBe(true);
    expect(
      lockBehind(
        item({ flake: 'github:me/shells#web', floating: true, approvedHash: HASH_A }),
        flakeLock(ref, REV_A, true),
      ),
    ).toBe(false);
    expect(lockBehind(item({ packages: ['hello'], nixpkgs, approvedHash: HASH_B }), packagesLock(['hello']))).toBe(
      true,
    );
  });

  test('a floating flake whose address is the same is NEVER behind here: its moves stay with relock', () => {
    const ref = `github:me/shells/${REV_B}?narHash=sha256-y#web`;
    expect(lockBehind(item({ flake: 'github:me/shells#web', floating: true }), flakeLock(ref, REV_B, true))).toBe(
      false,
    );
    expect(lockBehind(item({ flake: 'github:me/shells', floating: true }), flakeLock(ref, REV_B, true))).toBe(true);
  });
});

describe('what a start says while its lock is behind', () => {
  const lock = packagesLock(['hello']);
  test('names the shell, the moment of the last good version with its zone, and a reason from our own list', () => {
    expect(momentWords(lock.resolvedAt, 'UTC')).toBe('Dec 23, 2026, 5:12 PM UTC');
    expect(momentWords(lock.resolvedAt, 'America/Los_Angeles')).toBe('Dec 23, 2026, 9:12 AM PST');
    expect(momentWords(lock.resolvedAt)).toContain('2026');
    expect(behindSentence('web', lock, 'not-made', 'fy', 'UTC')).toBe(
      'The shell "web" starts with its version of Dec 23, 2026, 5:12 PM UTC; the newer one is not ready: it has not been made yet.',
    );
    expect(behindSentence('web', lock, 'waits-for-you', 'fy', 'UTC')).toContain('run `fy shell relock web`');
    expect(behindSentence('web', lock, 'no-nix', 'fy', 'UTC')).toContain('nix is not installed');
    expect(behindSentence('web', lock, 'failed', 'fy', 'UTC')).toContain('tried again');
    expect(behindSentence('web', lock, 'cannot-build', 'fy', 'UTC')).toBe(
      'The shell "web" starts with its version of Dec 23, 2026, 5:12 PM UTC; the newer one is not ready: it could not be built.',
    );
  });

  test('only a reason that can heal by itself is tried again', () => {
    expect(['not-made', 'failed', 'cannot-build'].map(reason => healsByItself(reason as 'failed'))).toEqual([
      true,
      true,
      true,
    ]);
    expect(['waits-for-you', 'no-nix'].map(reason => healsByItself(reason as 'no-nix'))).toEqual([false, false]);
  });
});
