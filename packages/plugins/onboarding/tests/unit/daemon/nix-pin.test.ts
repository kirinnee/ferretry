import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import {
  NIX_INSTALLERS,
  NIX_VERSION,
  NIXPKGS,
  nixpkgsAddress,
  nixSystemOf,
  pinFolder,
} from '../../../daemon/lib/nix-pin.ts';

const lock = JSON.parse(readFileSync(join(import.meta.dir, '../../../../../../flake.lock'), 'utf8'));

describe('the Nix pin', () => {
  test('the nixpkgs revision AND narHash are those of our flake.lock', () => {
    expect(NIXPKGS.rev).toBe(lock.nodes.nixpkgs.locked.rev);
    expect(NIXPKGS.narHash).toBe(lock.nodes.nixpkgs.locked.narHash);
  });

  test('the address names both, and the folder is the short revision', () => {
    expect(nixpkgsAddress()).toBe(`github:NixOS/nixpkgs/${NIXPKGS.rev}?narHash=${encodeURIComponent(NIXPKGS.narHash)}`);
    expect(nixpkgsAddress()).not.toMatch(/[+ ]/u);
    expect(pinFolder()).toBe(NIXPKGS.rev.slice(0, 12));
  });

  test("every installer is the one version, on the maker's own host, with a sha256 and a size", () => {
    for (const entry of Object.values(NIX_INSTALLERS)) {
      expect(entry.url).toBe(`https://releases.nixos.org/nix/nix-${NIX_VERSION}/${entry.file}`);
      expect(entry.sha256).toMatch(/^[0-9a-f]{64}$/u);
      expect(entry.bytes).toBeGreaterThan(1_000_000);
    }
    expect(Object.keys(NIX_INSTALLERS).sort()).toEqual(['darwin-arm64', 'linux-arm64', 'linux-x64']);
  });

  test('the systems: Linux Intel and ARM, a Mac with Apple silicon; no Intel Mac', () => {
    expect(nixSystemOf('linux', 'x64')).toBe('linux-x64');
    expect(nixSystemOf('linux', 'arm64')).toBe('linux-arm64');
    expect(nixSystemOf('darwin', 'arm64')).toBe('darwin-arm64');
    expect(nixSystemOf('darwin', 'x64')).toBeUndefined();
    expect(nixSystemOf('linux', 'riscv64')).toBeUndefined();
    expect(nixSystemOf('win32', 'x64')).toBeUndefined();
  });
});
