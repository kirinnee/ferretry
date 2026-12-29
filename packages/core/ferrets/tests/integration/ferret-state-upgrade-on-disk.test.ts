import { afterEach, describe, expect, test } from 'bun:test';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { state } from '@ferretry/kernel/host';
import { FerretStateFile } from '../../contract/index.ts';

/**
 * A ferret's `state.json` of the release before (format 1, `tests/fixtures/upgrade/state.v1.json`) through the REAL port on a REAL disk:
 * every kind of ferret opens whole, a damaged one is left as it lies, and a write that breaks leaves the old file readable.
 */
type HostFs = ReturnType<typeof state.createNodeHostFs>;
const homes: string[] = [];
afterEach(async () => {
  for (const home of homes.splice(0)) await rm(home, { recursive: true, force: true });
});

const waiting = JSON.parse(
  await readFile(new URL('../fixtures/upgrade/state.v1.json', import.meta.url), 'utf8'),
) as Record<string, unknown>;
const { permissionRequest, turnState: _open, ...quiet } = waiting;
const KINDS: Readonly<Record<string, Record<string, unknown>>> = {
  waiting: { ...waiting, permissionRequest: { ...(permissionRequest as object), what: 'b'.repeat(500) } },
  running: { ...quiet, turnState: 'working', pid: 4242 },
  ended: { ...quiet, status: 'completed' },
  stopped: { ...quiet, status: 'stopped', turnState: 'your-turn' },
};
const bodyOf = ({ format: _format, ...body }: Record<string, unknown>) => body;
const fileOf = (home: string, ferret: string) => join(home, 'state', 'ferrets', ferret, 'state.json');

async function homeWith(files: Readonly<Record<string, string>>): Promise<string> {
  const home = await mkdtemp(join(tmpdir(), 'fy-ferret-state-'));
  homes.push(home);
  await mkdir(join(home, 'state', 'ferrets'), { recursive: true, mode: 0o700 });
  for (const [ferret, text] of Object.entries(files)) {
    await mkdir(join(home, 'state', 'ferrets', ferret), { mode: 0o700 });
    await writeFile(fileOf(home, ferret), text, { mode: 0o600 });
  }
  return home;
}

/** A daemon that starts: a port of its own over the same folder. */
const portOn = (home: string, fs: HostFs = state.createNodeHostFs()) =>
  state.createStatePort({ home, pluginId: 'ferrets', files: [FerretStateFile], fs });

describe('state.json of the release before', () => {
  test.each(Object.keys(KINDS))('%s: opens whole, stands at format 2 and leaves nothing beside it', async kind => {
    const old = KINDS[kind] as Record<string, unknown>;
    const home = await homeWith({ f1: JSON.stringify(old) });
    expect((await portOn(home).read(FerretStateFile, 'f1')) as unknown).toEqual({ ok: true, value: bodyOf(old) });
    expect(JSON.parse(await readFile(fileOf(home, 'f1'), 'utf8'))).toEqual({ ...old, format: 2 });
    expect(await readdir(join(home, 'state', 'ferrets', 'f1'))).toEqual(['state.json']);
  });

  test.each([
    ['torn', '{"format":1,"id":"f1","sta'],
    ['a status nobody knows', JSON.stringify({ ...quiet, status: 'transcending' })],
    ['a turn that is no number', JSON.stringify({ ...waiting, turn: 'three' })],
  ])('damaged (%s): said as damaged, never as empty, and not one byte of it is written', async (_name, text) => {
    const home = await homeWith({ f1: text });
    const read = await portOn(home).read(FerretStateFile, 'f1');
    expect(read.ok).toBe(false);
    expect(await readFile(fileOf(home, 'f1'), 'utf8')).toBe(text);
  });

  test('the write breaks: the old file stands as it was, and the next start opens it', async () => {
    const text = JSON.stringify(KINDS.waiting);
    const home = await homeWith({ f1: text });
    const real = state.createNodeHostFs();
    const full = new Proxy(real, {
      get: (target, key) => {
        if (key === 'writeAtomic')
          return async () => {
            throw new Error('ENOSPC: no space left on device');
          };
        const value = Reflect.get(target, key, target) as unknown;
        return typeof value === 'function' ? value.bind(target) : value;
      },
    });
    expect((await portOn(home, full).read(FerretStateFile, 'f1')).ok).toBe(false);
    expect(await readFile(fileOf(home, 'f1'), 'utf8')).toBe(text);
    expect((await portOn(home).read(FerretStateFile, 'f1')).ok).toBe(true);
  });

  test('the first read and a write at once: the write is never lost under the step', async () => {
    const old = KINDS.waiting as Record<string, unknown>;
    const home = await homeWith({ f1: JSON.stringify(old) });
    const port = portOn(home);
    const written = { ...bodyOf(old), turn: 4 };
    await Promise.all([
      port.read(FerretStateFile, 'f1'),
      port.write(FerretStateFile, written as never, 'f1'),
      port.read(FerretStateFile, 'f1'),
    ]);
    expect((await port.read(FerretStateFile, 'f1')) as unknown).toEqual({ ok: true, value: written });
  });

  test('a long question stands open over a restart: the same id, sign by sign', async () => {
    const home = await homeWith({ f1: JSON.stringify(KINDS.waiting) });
    const what = Array.from({ length: 200 }, (_, row) => `echo "bed ${row}"`)
      .join('\n')
      .padEnd(4_600, '#');
    const asked = {
      ...bodyOf(waiting),
      permissionRequest: { ...(permissionRequest as object), id: 'fedcba9876543210', what },
    };
    await portOn(home).write(FerretStateFile, asked as never, 'f1');
    expect((await portOn(home).read(FerretStateFile, 'f1')) as unknown).toEqual({ ok: true, value: asked });
  });

  test('one sign over the bound is refused at the write, never cut', async () => {
    const home = await homeWith({ f1: JSON.stringify(KINDS.running) });
    const port = portOn(home);
    await port.read(FerretStateFile, 'f1');
    const before = await readFile(fileOf(home, 'f1'), 'utf8');
    const over = {
      ...bodyOf(waiting),
      permissionRequest: { ...(permissionRequest as object), what: 'c'.repeat(16_001) },
    };
    await expect(port.write(FerretStateFile, over as never, 'f1')).rejects.toThrow();
    expect(await readFile(fileOf(home, 'f1'), 'utf8')).toBe(before);
  });
});
