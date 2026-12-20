import { expect, test } from 'bun:test';
import type { KernelPorts, RootHandle } from '@ferretry/kernel/contract';
import { kiroHomes } from '../../daemon/lib/home.ts';

type Entry = {
  readonly name: string;
  readonly kind: 'file' | 'directory';
  readonly links: number;
  readonly size: number;
};

/** A stand-in handle over one old session folder: only what the carry reads, and every write is recorded. */
function handleWith(session: readonly Entry[]) {
  const writes: string[] = [];
  const old = 'home/.kiro/sessions/aaaaaaaaaaaaaaaa';
  const kinds = new Map<string, 'file' | 'directory'>([
    ['home/.kiro/sessions', 'directory'],
    [old, 'directory'],
    [`${old}/sess_big`, 'directory'],
  ]);
  const handle = {
    resolve: (relative: string) => ({ ok: true, value: relative }),
    lstat: async (at: string) => (kinds.has(at) ? { kind: kinds.get(at) } : undefined),
    list: async (at: string) => (at === 'home/.kiro/sessions' ? ['aaaaaaaaaaaaaaaa'] : at === old ? ['sess_big'] : []),
    entries: async (at: string) => (at === `${old}/sess_big` ? session : []),
    makeDirectory: async (at: string) => void writes.push(`mkdir ${at}`),
    readBytes: async () => new Uint8Array(1),
    writeBytes: async (at: string) => void writes.push(`write ${at}`),
    remove: async (at: string) => void writes.push(`remove ${at}`),
    rename: async (from: string, to: string) => void writes.push(`rename ${from} ${to}`),
  } as unknown as RootHandle;
  return { handle, writes };
}

const kernel = { roots: {} } as unknown as Pick<KernelPorts, 'roots'>;

test('a session holding more names than the cap stops the carry and is never published', async () => {
  const { handle, writes } = handleWith([
    { name: 'a.json', kind: 'file', links: 1, size: 1 },
    { name: 'b.json', kind: 'file', links: 1, size: 1 },
  ]);
  await expect(kiroHomes(kernel, { maxSessionEntries: 1 }).carryEarlierSessions(handle)).rejects.toThrow(
    'too many files',
  );
  expect(writes.some(write => write.startsWith('rename'))).toBe(false);
});

test('a session file larger than the cap stops the carry before it is read, and is never published', async () => {
  const { handle, writes } = handleWith([{ name: 'huge.jsonl', kind: 'file', links: 1, size: 256 * 1024 * 1024 + 1 }]);
  await expect(kiroHomes(kernel).carryEarlierSessions(handle)).rejects.toThrow('too large');
  expect(writes.some(write => write.startsWith('write') || write.startsWith('rename'))).toBe(false);
});
