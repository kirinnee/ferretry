import { afterAll, expect, test } from 'bun:test';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { quarantinePath } from '../../../../daemon/adapters/worktrees/quarantine.ts';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { cleanupTempDirectories } from '../support/repository.ts';
import type { WorktreeSessionFact } from '../../../../daemon/lib/worktrees/service.ts';
import { fixture } from '../support/trash-world.ts';

afterAll(cleanupTempDirectories);

const yes = answering(async () => true);

test.each([true, undefined])('unknown or positive process use %s refuses before intent', async use => {
  const f = await fixture();
  f.setProcess(use);
  await expect(f.trash()).rejects.toThrow('process use');
  expect(f.row().trash).toBeUndefined();
  // Positive control: with the fact reset the same world IS trashed, so the refusal above was this row's own.
  f.setProcess(false);
  await f.trash();
  expect(f.row().trash).toBeDefined();
});

test.each(['live', 'shared', 'recent', 'missing', 'unknown'] as const)('keeps a %s ferret checkout', async kind => {
  const f = await fixture();
  const owner: WorktreeSessionFact = {
    id: 'ended',
    cwd: f.target,
    status: 'stopped',
    finishedAt: '2026-11-01T00:00:00.000Z',
    mode: 'auto',
    birth: 'agent',
  };
  const reviewed = await f.request();
  f.setSessions(
    kind === 'unknown'
      ? undefined
      : kind === 'missing'
        ? []
        : kind === 'shared'
          ? [owner, { ...owner, id: 'second', status: 'running' }]
          : [
              {
                ...owner,
                ...(kind === 'live' ? { status: 'running' as const } : {}),
                ...(kind === 'recent' ? { finishedAt: '2026-11-16T00:00:00.000Z' } : {}),
              },
            ],
  );
  await expect(f.built.trash!.trash(reviewed, yes)).rejects.toThrow();
  expect(f.row().trash).toBeUndefined();
  // Positive control: the ended owner alone, the same review: the checkout IS trashed.
  f.setSessions([owner]);
  await f.built.trash!.trash(reviewed, yes);
  expect(f.row().trash).toBeDefined();
});

test('probe 1 move: permission revoked during any terminal read leaves the checkout in place', async () => {
  const clean = await fixture();
  const request = await clean.request();
  const before = clean.terminalSamples.length;
  await clean.built.trash!.trash(request, yes);
  const reads = clean.terminalSamples.length - before;
  for (let at = 1; at <= reads; at++) {
    const f = await fixture();
    const wanted = await f.request();
    const start = f.terminalSamples.length;
    let allowed = true;
    f.atTerminalRead(read => {
      if (read - start === at) allowed = false;
    });
    await f.built
      .trash!.trash(
        wanted,
        saying(() => allowed),
      )
      .catch(() => undefined);
    if (!allowed) expect([at, await f.io.fileSystem.type(f.target)]).toEqual([at, 'directory']);
  }
}, 120_000);

test('probe 1 purge: permission revoked during any terminal read unlinks nothing more', async () => {
  const setup = async () => {
    const f = await fixture();
    await mkdir(path.join(f.target, 'node_modules'));
    for (let n = 0; n < 5; n++) await Bun.write(path.join(f.target, 'node_modules', `f${n}`), 'x');
    await f.trash();
    f.clock.advance(7 * 24 * 60 * 60_000);
    return f;
  };
  const files = async (f: Awaited<ReturnType<typeof setup>>) =>
    [0, 1, 2, 3, 4].filter(n => existsSync(path.join(quarantinePath(f.row()), 'node_modules', `f${n}`))).length;
  const clean = await setup();
  const before = clean.terminalSamples.length;
  await clean.build().trash!.purge(yes);
  const reads = clean.terminalSamples.length - before;
  expect(reads).toBeGreaterThan(0);
  for (let at = 1; at <= reads; at++) {
    const f = await setup();
    const start = f.terminalSamples.length;
    let allowed = true;
    f.atTerminalRead(read => {
      if (read - start === at) allowed = false;
    });
    await f.build().trash!.purge(saying(() => allowed));
    // Nothing unlinked, and the checkout can still be restored: the irreversible journal phase was never written.
    if (!allowed) expect([at, await files(f), f.row().trash?.phase]).toEqual([at, 5, 'held']);
  }
}, 120_000);

test('a move whose authorization turns to no at any step leaves the checkout exactly where it was', async () => {
  let asked = 0;
  const full = await fixture();
  await full.built.trash!.trash(
    await full.request(),
    answering(async () => {
      asked++;
      return true;
    }),
  );
  // The queue admission, before the identity is recorded, and immediately before the rename.
  expect(asked).toBeGreaterThanOrEqual(3);
  for (let allowed = 0; allowed < asked; allowed++) {
    const f = await fixture();
    let calls = 0;
    await expect(
      f.built.trash!.trash(
        await f.request(),
        answering(async () => ++calls <= allowed),
      ),
    ).rejects.toThrow('no longer authorized');
    expect(await f.io.fileSystem.type(f.target)).toBe('directory');
    expect(await f.io.fileSystem.type(quarantinePath(f.row()))).toBe('missing');
    // Even a refusal after the journal (just before the rename) is settled at once: no row left moving, no git lock left on.
    expect(f.row().trash).toBeUndefined();
    expect((await f.trash()).phase).toBe('held');
  }
  // An answer that throws is a no, never a yes.
  const throwing = await fixture();
  await expect(
    throwing.built.trash!.trash(
      await throwing.request(),
      answering(async () => {
        throw new Error('blessings unreadable');
      }),
    ),
  ).rejects.toThrow('no longer authorized');
  expect(await throwing.io.fileSystem.type(throwing.target)).toBe('directory');
});
