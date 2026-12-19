import { describe, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { ExecutableBuildCheck } from '../../../host/hosted/adapters/build.ts';
import { planLaunch, type LaunchPlan } from '../../../host/hosted/lib/launch.ts';
import { BUILD, INSTANCE, OWNER, TAILS } from '../../unit/hosted/rig.ts';
import type { BuildHash, ProcessEpoch } from '../../../contract/bus/index.ts';

const ABC_SHA256 = 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad' as BuildHash;
const plan = (executable: readonly string[], scoped = false): LaunchPlan =>
  planLaunch({
    kind: TAILS,
    launched: {
      identity: { kind: TAILS.kind, owner: OWNER, instance: INSTANCE, epoch: 1 as ProcessEpoch },
      build: BUILD,
    },
    executable,
    product: 'fixture',
    platform: 'linux',
    userManager: scoped,
    environment: {},
  });

describe('the real executable fingerprint', () => {
  test('hashes the hosted executable inside a scope, caches the running build once, and rejects a replaced candidate', async () => {
    // Arrange
    const directory = mkdtempSync(join(tmpdir(), 'hosted-hash-'));
    const own = join(directory, 'running');
    const candidate = join(directory, 'candidate');
    writeFileSync(own, 'abc');
    writeFileSync(candidate, 'abc');
    const subject = new ExecutableBuildCheck({ executable: own, source: false });
    try {
      // Act / Assert: systemd-run is a wrapper, not the executable being fingerprinted.
      expect(await subject.verify(plan([candidate], true))).toEqual({ kind: 'verified', sha256: ABC_SHA256 });
      expect(await subject.verify({ ...plan([candidate]), argv: [own, 'tails'] })).toMatchObject({ kind: 'refused' });
      writeFileSync(own, 'replacement at the install path');
      expect(await subject.verify(plan([candidate]))).toEqual({ kind: 'verified', sha256: ABC_SHA256 });
      writeFileSync(candidate, 'another build');
      expect(await subject.verify(plan([candidate]))).toEqual({
        kind: 'refused',
        sentence: 'fyd tails is a different build than this daemon; reinstall',
      });
      expect(await subject.verify(plan([join(directory, 'missing')]))).toMatchObject({
        kind: 'refused',
        sentence: 'fyd tails executable build could not be verified; reinstall',
      });
      for (const executable of [[], ['relative-fyd'], [candidate, 'fyd.ts']]) {
        expect(await subject.verify(plan(executable))).toMatchObject({ kind: 'refused' });
      }
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  test('an unreadable running file fails closed; a source run explicitly declares the gap without hashing Bun', async () => {
    // Arrange
    const input = plan(['/nonexistent/hosted-build']);
    const subject = new ExecutableBuildCheck({ executable: '/nonexistent/running-build', source: false });
    const source = new ExecutableBuildCheck({ executable: '/nonexistent/bun', source: true });

    // Act / Assert
    expect(await subject.verify({ ...input, argv: [] })).toEqual({
      kind: 'refused',
      sentence: 'fyd hosted process executable build could not be verified; reinstall',
    });
    expect(await source.verify(input)).toEqual({
      kind: 'gap',
      sentence:
        'GAP: source runs via Bun cannot prove the hosted executable build; the hello build check still applies.',
    });
  });
});
