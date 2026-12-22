import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { FencedPath } from '../../../contract/bound.ts';
import { nodeFs } from '../../../host/adapters/node-fs.ts';
import { withinDeadline } from '../../../host/root-reads.ts';
import { ensureInternalRootBases, rootsPortFor } from '../../../host/roots.ts';

/** CORE-1: every root read has a byte cap (default 1 MiB) and a deadline; a cut is an error unless allowed. */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const MIB = 1024 * 1024;

async function rootWith(files: Readonly<Record<string, number>>) {
  const parent = await realpath(await mkdtemp(`${tmpdir()}/fy-read-caps-`));
  parents.push(parent);
  const home = `${parent}/home`;
  await mkdir(`${home}/state`, { recursive: true, mode: 0o700 });
  const fs = nodeFs(() => 'r');
  const layout = { home, plugin: 'stranger', worktrees: `${home}-worktrees` };
  await ensureInternalRootBases(fs, layout, ['agent-homes']);
  const root = rootsPortFor(fs, layout, ['agent-homes'], () => undefined, { random: () => 'r' }).root('agent-homes', {
    subfolder: 'F1',
  });
  const names: Record<string, FencedPath> = {};
  for (const [name, size] of Object.entries(files)) {
    const path = root.resolve(name);
    if (!path.ok) throw new Error(path.error);
    await root.writeBytes(path.value as FencedPath, new Uint8Array(size).fill(97));
    names[name] = path.value as FencedPath;
  }
  return { root, names };
}

const failureOf = async (run: () => Promise<unknown>): Promise<{ refusal?: string } | undefined> =>
  await run().then(
    () => undefined,
    (error: unknown) => error as { refusal?: string },
  );

describe('root reads are capped (CORE-1)', () => {
  test('a read that names no cap stops at the 1 MiB default: a 2 MiB file is refused too_large', async () => {
    const { root, names } = await rootWith({ big: 2 * MIB, exact: MIB });
    expect((await failureOf(() => root.readBytes(names.big!)))?.refusal).toBe('too_large');
    expect((await failureOf(() => root.readText(names.big!)))?.refusal).toBe('too_large');
    expect((await root.readBytes(names.exact!)).byteLength).toBe(MIB);
  });

  test('a named cap is the cap: a cut is an error, a file at the cap is whole', async () => {
    const { root, names } = await rootWith({ f: 100 });
    expect((await failureOf(() => root.readBytes(names.f!, 99)))?.refusal).toBe('too_large');
    expect((await root.readBytes(names.f!, 100)).byteLength).toBe(100);
  });

  test('allowTruncated returns the first bytes up to the cap', async () => {
    const { root, names } = await rootWith({ f: 100 });
    expect((await root.readBytes(names.f!, 10, { allowTruncated: true })).byteLength).toBe(10);
    expect((await root.readText(names.f!, 10, { allowTruncated: true })).length).toBe(10);
  });

  test('readDurable says it was cut (truncated: true) and only with allowTruncated', async () => {
    const { root, names } = await rootWith({ f: 100 });
    expect((await failureOf(() => root.readDurable(names.f!, 10)))?.refusal).toBe('too_large');
    const cut = await root.readDurable(names.f!, 10, undefined, { allowTruncated: true });
    expect(cut?.bytes.byteLength).toBe(10);
    expect(cut?.truncated).toBe(true);
    const whole = await root.readDurable(names.f!, 100);
    expect(whole?.truncated).toBeUndefined();
  });

  test('the sentence says the limit and how to raise it, and names no path', async () => {
    const { root, names } = await rootWith({ f: 100 });
    const cut = await failureOf(() => root.readBytes(names.f!, 10));
    expect((cut as Error).message).toContain('limit of 10 bytes');
    expect((cut as Error).message).toContain('allowTruncated');
    expect((cut as Error).message).not.toContain('/');
    const slow = await failureOf(() => root.readBytes(names.f!, undefined, { timeout: 0 as never }));
    expect((slow as Error).message).toContain('timeout');
  });

  test('a window and a tail are exact reads, never a cut', async () => {
    const { root, names } = await rootWith({ f: 100 });
    expect((await root.readBytes(names.f!, { offset: 0, length: 10 })).byteLength).toBe(10);
    expect((await root.readTail(names.f!, 10)).bytes.byteLength).toBe(10);
  });

  test('a read past its deadline is refused timed_out', async () => {
    const { root, names } = await rootWith({ f: 10 });
    const refusal = await failureOf(() => root.readBytes(names.f!, undefined, { timeout: 0 as never }));
    expect(refusal?.refusal).toBe('timed_out');
  });
});

describe('a read deadline of 0 is decided, not raced', () => {
  test('withinDeadline refuses a deadline of 0 before the read starts', async () => {
    let started = false;
    const refusal = await failureOf(() =>
      withinDeadline({ timeout: 0 as never }, async () => {
        started = true;
        return 'done';
      }),
    );
    expect(refusal?.refusal).toBe('timed_out');
    expect(started).toBe(false);
  });

  test('a read still going at a real deadline is refused timed_out (the timer itself)', async () => {
    const refusal = await failureOf(() => withinDeadline({ timeout: 1 as never }, () => new Promise<never>(() => {})));
    expect(refusal?.refusal).toBe('timed_out');
  });

  test('a deadline above 0 still lets a read that finishes in time answer', async () => {
    expect(await withinDeadline({ timeout: 60_000 as never }, async () => 'done')).toBe('done');
  });
});
