import { describe, expect, test } from 'bun:test';
import { MemoryStateFolder } from '@ferretry/kernel/testing';
import type { StatePort } from '@ferretry/kernel/contract';
import { MODELS_STATE, VERIFIED_STATE, VoiceEngineError } from '../../../contract/index.ts';
import { FileProofs, type MemoStorePort } from '../../../daemon/adapters/file-proofs.ts';
import { StateEngineFiles } from '../../../daemon/adapters/state-engine-files.ts';
import { StateVerifiedMemo } from '../../../daemon/adapters/state-verified-memo.ts';
import { ENGINE_DIR, type EngineFile } from '../../../daemon/lib/engine/catalog.ts';
import { NOT_THE_PIN_SENTENCE } from '../../../daemon/lib/host/protocol.ts';
import { ChildStopped } from '../../../daemon/lib/native/stopped.ts';

const SHA = 'c'.repeat(64);
const file: EngineFile = {
  role: 'encoder',
  label: 'The encoder',
  url: 'https://example.test/e',
  bytes: 10,
  sha256: SHA,
};
const noStore: MemoStorePort = { read: async () => [], write: async () => undefined };
const state = (): StatePort => new MemoryStateFolder().port([MODELS_STATE, VERIFIED_STATE]);

function files(put: (chunks: AsyncIterable<Uint8Array>) => Promise<unknown>) {
  const asked: { dir: string; name: string; bytes: number; sha256: string }[] = [];
  const proofs = new FileProofs({
    bulk: { hash: async () => ({ matches: true }) },
    store: noStore,
    identity: async () => undefined,
    nowMs: () => 0,
    sleep: async () => undefined,
  });
  return {
    asked,
    adapter: new StateEngineFiles(
      state(),
      { diskFreeBytes: async () => undefined },
      {
        put: async (target, chunks) => {
          asked.push({ ...target });
          await put(chunks);
          return { device: '1', inode: '2' };
        },
      },
      proofs,
    ),
  };
}
const none = (async function* () {})();

describe('the engine files adapter saves a download through the bulk lane', () => {
  test('it names the models folder and the file under it, never a path of its own', async () => {
    const { adapter, asked } = files(async () => undefined);
    await adapter.put(file, none);
    expect(asked).toHaveLength(1);
    expect(asked[0]).toMatchObject({ name: `${ENGINE_DIR}/encoder`, bytes: 10, sha256: SHA });
    expect(asked[0]?.dir).toMatch(/\/models$/u);
    expect(adapter.pathOf(file)).toBe(`${asked[0]?.dir}/${ENGINE_DIR}/encoder`);
  });

  test('a download that was not the pin is hash_mismatch; any other failure of saving it is write_failed; the caller’s own failure passes through', async () => {
    const notThePin = files(async () => {
      throw new Error(NOT_THE_PIN_SENTENCE);
    });
    await expect(notThePin.adapter.put(file, none)).rejects.toMatchObject({ code: 'hash_mismatch' });
    const diskFull = files(async () => {
      throw new Error('A speech file could not be saved on this machine.');
    });
    await expect(diskFull.adapter.put(file, none)).rejects.toMatchObject({ code: 'write_failed' });
    const down = new VoiceEngineError('download_failed', 'The encoder stopped downloading part way.');
    const dropped = files(async () => {
      throw down;
    });
    await expect(dropped.adapter.put(file, none)).rejects.toBe(down);
  });

  test('a voice host that stopped while the file came in says so (Install again), not a disk fault', async () => {
    const stopped = files(async () => {
      throw new ChildStopped('The voice host stopped: it was ended by the system.');
    });
    const failure = await stopped.adapter.put(file, none).catch((error: unknown) => error);
    expect(failure).toMatchObject({ code: 'write_failed' });
    expect((failure as Error).message).toMatch(/voice host stopped. Install again/u);
    expect((failure as Error).message).not.toMatch(/on this machine/u);
  });
});

describe('the memo in state/voice/verified.json', () => {
  test('rows written come back; a document that is not a memo reads as an empty one', async () => {
    const folder = new MemoryStateFolder();
    const store = new StateVerifiedMemo(folder.port([VERIFIED_STATE]));
    expect(await store.read()).toEqual([]);
    const row = { name: 'parakeet/encoder', identity: '1:2:3:4:5', sha256: SHA, provedAt: 7 };
    await store.write({ rows: [row] });
    expect(await store.read()).toEqual([row]);
    folder.plant(VERIFIED_STATE, '{"format":1,"rows":[{"name":1}]}');
    expect(await store.read()).toEqual([]);
    folder.plant(VERIFIED_STATE, 'not json at all');
    expect(await store.read()).toEqual([]);
  });
});
