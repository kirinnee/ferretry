import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { FileProofs, type MemoStorePort, SETTLE_WAIT_MS } from '../../../daemon/adapters/file-proofs.ts';
import { MAX_ROW_AGE_MS, type MemoDocument, type MemoRow } from '../../../daemon/lib/native/memo.ts';
import { hashFile } from '../../../daemon/worker/bulk-ops.ts';
import type { BulkFile } from '../../../daemon/lib/host/protocol.ts';

const sha = (bytes: Uint8Array): string => createHash('sha256').update(bytes).digest('hex');

let root = '';
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'file-proofs-'));
  await mkdir(join(root, 'speech'), { recursive: true });
});
afterEach(async () => {
  await rm(root, { recursive: true, force: true });
});

/** A bulk lane that hashes in this process, and counts how many files it was asked to hash. */
const bulk = () => {
  const asked: string[] = [];
  return {
    asked,
    hash: async (file: BulkFile) => {
      asked.push(file.name);
      return await hashFile(file);
    },
  };
};
/** A memo store in memory that keeps what was written, as the state file does between runs. */
const store = () => {
  const kept: { rows: readonly MemoRow[]; writes: number } = { rows: [], writes: 0 };
  const port: MemoStorePort = {
    read: async () => kept.rows,
    write: async (document: MemoDocument) => {
      kept.rows = document.rows;
      kept.writes += 1;
    },
  };
  return { kept, port };
};
/**
 * The identity the state port gives: (inode, size, mtime, device, ctime), only once settled (here: the change time is older than
 * `settledAfterMs`, so a test can say a file is "too fresh").
 */
const identityOf =
  (settledAfterMs = 0) =>
  async (name: string): Promise<string | undefined> => {
    try {
      const info = await stat(join(root, name), { bigint: true });
      if (Date.now() - Number(info.ctimeNs / 1_000_000n) <= settledAfterMs) return undefined;
      return `${info.ino}:${info.size}:${info.mtimeNs}:${info.dev}:${info.ctimeNs}`;
    } catch {
      return undefined;
    }
  };
const parts = (
  lane: ReturnType<typeof bulk>,
  port: MemoStorePort,
  over: { nowMs?: () => number; settledAfterMs?: number } = {},
) => ({
  bulk: lane,
  store: port,
  identity: identityOf(over.settledAfterMs),
  nowMs: over.nowMs ?? (() => Date.now()),
  sleep: async (ms: number) => void (await Bun.sleep(ms)),
});
/** A file written a moment ago is "settled" for these tests once its change time is a few ms old. */
const settle = async (): Promise<void> => void (await Bun.sleep(30));

describe('proving a file against its pin, once', () => {
  const bytes = new TextEncoder().encode('the pinned bytes of a model');
  const pin = { bytes: bytes.length, sha256: sha(bytes) };
  const NAME = 'speech/encoder';
  const written = async (content: Uint8Array = bytes): Promise<void> => {
    await writeFile(join(root, NAME), content);
    await settle();
  };

  test('the first look hashes the file, the next does not (same file, same identity)', async () => {
    await written();
    const lane = bulk();
    const proofs = new FileProofs(parts(lane, store().port));
    expect(await proofs.verify(root, NAME, pin)).toBe(true);
    expect(await proofs.verify(root, NAME, pin)).toBe(true);
    expect(await proofs.verify(root, NAME, pin)).toBe(true);
    expect(lane.asked).toEqual([NAME]);
  });

  test('a restart does not hash it again: the memo was written and a new daemon reads it', async () => {
    await written();
    const kept = store();
    expect(await new FileProofs(parts(bulk(), kept.port)).verify(root, NAME, pin)).toBe(true);
    expect(kept.kept.writes).toBe(1);
    const second = bulk();
    expect(await new FileProofs(parts(second, kept.port)).verify(root, NAME, pin)).toBe(true);
    expect(second.asked).toEqual([]);
  });

  test('a file that was rewritten, with the same size and other bytes, is hashed again and refused: no row vouches for another identity', async () => {
    await written();
    const kept = store();
    await new FileProofs(parts(bulk(), kept.port)).verify(root, NAME, pin);
    const tampered = bytes.slice();
    tampered[0] = (tampered[0] ?? 0) ^ 1;
    await written(tampered);
    const lane = bulk();
    expect(await new FileProofs(parts(lane, kept.port)).verify(root, NAME, pin)).toBe(false);
    expect(lane.asked).toEqual([NAME]);
    // The row is gone: even the original bytes, written back later, have to be proved again.
    expect(kept.kept.rows).toEqual([]);
  });

  test('a file replaced by a copy of itself (a new inode) is hashed again', async () => {
    await written();
    const kept = store();
    await new FileProofs(parts(bulk(), kept.port)).verify(root, NAME, pin);
    await rm(join(root, NAME));
    await written();
    const lane = bulk();
    expect(await new FileProofs(parts(lane, kept.port)).verify(root, NAME, pin)).toBe(true);
    expect(lane.asked).toEqual([NAME]);
  });

  test('a pin that moved is a miss, even for a file that did not', async () => {
    await written();
    const kept = store();
    await new FileProofs(parts(bulk(), kept.port)).verify(root, NAME, pin);
    const lane = bulk();
    expect(
      await new FileProofs(parts(lane, kept.port)).verify(root, NAME, {
        bytes: bytes.length,
        sha256: sha(new Uint8Array(3)),
      }),
    ).toBe(false);
    expect(lane.asked).toEqual([NAME]);
  });

  test('a proof older than a week is not believed', async () => {
    await written();
    const kept = store();
    let now = Date.now();
    await new FileProofs(parts(bulk(), kept.port, { nowMs: () => now })).verify(root, NAME, pin);
    now += MAX_ROW_AGE_MS + 1;
    const lane = bulk();
    expect(await new FileProofs(parts(lane, kept.port, { nowMs: () => now })).verify(root, NAME, pin)).toBe(true);
    expect(lane.asked).toEqual([NAME]);
  });

  test('a file whose change time is too fresh to tell from a later write is hashed every time and never remembered', async () => {
    await writeFile(join(root, NAME), bytes);
    const kept = store();
    const lane = bulk();
    const proofs = new FileProofs(parts(lane, kept.port, { settledAfterMs: 60_000 }));
    await proofs.verify(root, NAME, pin);
    await proofs.verify(root, NAME, pin);
    expect(lane.asked).toEqual([NAME, NAME]);
    expect(kept.kept.rows).toEqual([]);
  });

  test('a file touched while it was being hashed is not remembered', async () => {
    await written();
    const kept = store();
    const moving = bulk();
    const touched = {
      ...moving,
      hash: async (file: BulkFile) => {
        const answer = await moving.hash(file);
        await writeFile(join(root, NAME), bytes); // the same bytes written again: its identity moved
        await settle();
        return answer;
      },
    };
    expect(await new FileProofs(parts(touched, kept.port)).verify(root, NAME, pin)).toBe(true);
    expect(kept.kept.rows).toEqual([]);
  });

  test('a missing file is bad, and a store that fails to read or write costs only a hash', async () => {
    const lane = bulk();
    const broken: MemoStorePort = {
      read: async () => {
        throw new Error('unreadable');
      },
      write: async () => {
        throw new Error('disk full');
      },
    };
    const proofs = new FileProofs(parts(lane, broken));
    expect(await proofs.verify(root, NAME, pin)).toBe(false);
    await written();
    expect(await proofs.verify(root, NAME, pin)).toBe(true);
    expect(await proofs.verify(root, NAME, pin)).toBe(true);
  });

  test('a file the bulk lane just wrote is remembered under the identity it has once it settles (waited for once); one touched meanwhile is not', async () => {
    await writeFile(join(root, NAME), bytes);
    const kept = store();
    const slept: number[] = [];
    const proofs = new FileProofs({
      ...parts(bulk(), kept.port, { settledAfterMs: 15 }),
      sleep: async ms => {
        slept.push(ms);
        await Bun.sleep(ms);
      },
    });
    await proofs.proved(NAME, pin.sha256);
    expect(slept).toEqual([SETTLE_WAIT_MS]);
    expect(kept.kept.rows.map(row => row.name)).toEqual([NAME]);
    const lane = bulk();
    expect(await new FileProofs(parts(lane, kept.port)).verify(root, NAME, pin)).toBe(true);
    expect(lane.asked).toEqual([]);
    await proofs.forget(NAME);
    expect(kept.kept.rows).toEqual([]);
    await new FileProofs(parts(bulk(), kept.port, { settledAfterMs: 60_000 })).proved(NAME, pin.sha256);
    expect(kept.kept.rows).toEqual([]);
  });
});
