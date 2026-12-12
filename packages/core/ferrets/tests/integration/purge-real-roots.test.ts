import { afterEach, expect, test } from 'bun:test';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { StatePort } from '@ferretry/kernel/contract';
import { nodeFs, rootsPortFor } from '@ferretry/kernel/host';
import type { FerretId } from '../../contract/index.ts';
import { ferretFileRemover } from '../../daemon/modules/purge.ts';

/**
 * CORE-79 (second fix): the purge removes a ferret's session folder through the REAL sessions root (the kernel's own
 * `rootsPortFor` over a real disk), not a stand-in that accepts any name. An unscoped `sessions` handle resolves nothing
 * (the kernel's scope rule: one minted ferret folder per handle), so a purge that asked for it was refused with "is not a name
 * the sessions root accepts" for EVERY ferret and never removed a file.
 */

const parents: string[] = [];
afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const GONE = 'f-gone-0001' as FerretId;
const KEPT = 'f-kept-0002' as FerretId;

async function world() {
  const parent = await mkdtemp(join(tmpdir(), 'purge-real-roots-'));
  parents.push(parent);
  const home = join(parent, 'fy');
  const sessions = join(home, 'state/ferrets/sessions');
  for (const id of [GONE, KEPT]) {
    await mkdir(join(sessions, id, 'effects'), { recursive: true, mode: 0o700 });
    await writeFile(join(sessions, id, 'effects/one.json'), '{}');
    await writeFile(join(sessions, id, 'environment.json'), '{}');
  }
  const roots = rootsPortFor(
    nodeFs(() => crypto.randomUUID()),
    { home, plugin: 'ferrets', worktrees: join(parent, 'worktrees') },
    ['sessions'],
    () => undefined,
  );
  const removedDocuments: string[] = [];
  const state = {
    remove: async (_file: unknown, name?: string) => void removedDocuments.push(name ?? ''),
  } as unknown as Pick<StatePort, 'remove'>;
  return { sessions, remove: ferretFileRemover({ state, roots }), removedDocuments };
}

test('the purge removes that ferret’s own session folder through the real sessions root, and nothing else', async () => {
  const w = await world();
  await w.remove(GONE);
  expect(existsSync(join(w.sessions, GONE))).toBe(false);
  expect(existsSync(join(w.sessions, KEPT, 'effects/one.json'))).toBe(true);
  expect(existsSync(join(w.sessions, KEPT, 'environment.json'))).toBe(true);
  expect(existsSync(w.sessions)).toBe(true);
  // Then its documents, for that ferret only.
  expect(new Set(w.removedDocuments)).toEqual(new Set([GONE]));
});

test('a ferret with no session folder is fine (a purge is repeatable), and an id that is no ferret folder name is refused, not followed', async () => {
  const w = await world();
  await rm(join(w.sessions, GONE), { recursive: true });
  await w.remove(GONE);
  expect(existsSync(join(w.sessions, KEPT))).toBe(true);
  await expect(w.remove('../sessions' as FerretId)).rejects.toThrow('not a name the sessions root accepts');
  expect(existsSync(join(w.sessions, KEPT))).toBe(true);
});
