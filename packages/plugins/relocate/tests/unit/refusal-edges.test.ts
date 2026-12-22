import { describe, expect, test } from 'bun:test';
import { RELOCATE_MAX_BUNDLE_BYTES, RELOCATE_MAX_FILE_BYTES } from '../../contract/index.ts';
import { type Checkout, CheckoutError } from '../../daemon/lib/checkout.ts';
import { RelocateRefused } from '../../daemon/lib/relocation.ts';
import { assertSnapshotSize } from '../../daemon/lib/snapshot.ts';
import { CONVERSATION, FERRET } from '../support/fake-ferrets.ts';
import { memoryTreeAt, moveSourceHead, runOnMemoryGit } from '../support/memory-git.ts';
import { targetWorld } from '../support/target.ts';
import { world } from '../support/world.ts';

runOnMemoryGit();

/** Where a move refuses at the edges: what is too big, what changed under it, what cannot be cleaned, what is not the source chosen. */
const refusal = async (work: Promise<unknown>): Promise<RelocateRefused> => {
  try {
    await work;
  } catch (error) {
    if (error instanceof RelocateRefused) return error;
    throw error;
  }
  throw new Error('expected a refusal');
};
const sized = (length: number): Uint8Array => ({ length }) as Uint8Array;

describe('what is too big to move', () => {
  test('a conversation over one file’s limit is refused at the preflight, before anything is stopped', async () => {
    const w = await world({
      conversation: { ok: true, value: { relPath: CONVERSATION.relPath, bytes: sized(RELOCATE_MAX_FILE_BYTES + 1) } },
    });
    const view = await w.relocation.preflight(FERRET, (await w.offer()).offer);
    expect(view.ok).toBe(false);
    expect(view.refusals.join(' ')).toContain('the conversation is larger than one file of a move can be');
    expect(w.ferrets.calls).toEqual([]);
  });

  test('a file that grew past the limit, or a bundle past 500 MB with its framing, is refused before it is sealed', () => {
    expect(() =>
      assertSnapshotSize([{ kind: 'session', path: 'big', bytes: sized(RELOCATE_MAX_FILE_BYTES + 1) }]),
    ).toThrow('big is larger than one file of a move can be');
    const eight = Array.from({ length: 8 }, (_, i) => ({
      kind: 'session' as const,
      path: `f${String(i)}`,
      bytes: sized(RELOCATE_MAX_FILE_BYTES),
    }));
    expect(RELOCATE_MAX_FILE_BYTES * 8).toBeGreaterThan(RELOCATE_MAX_BUNDLE_BYTES);
    expect(() => assertSnapshotSize(eight)).toThrow('the final move exceeds 500 MB');
    expect(() => assertSnapshotSize(eight.slice(0, 2))).not.toThrow();
  });
});

describe('a working tree that changes under the move', () => {
  test('a HEAD that moved while the files were being read refuses the export, and the source is resumed', async () => {
    const w = await world();
    const read = w.source.read.bind(w.source);
    w.source.read = async (file, limit) => {
      moveSourceHead(w.fixture, { head: 'f'.repeat(40) });
      return await read(file, limit);
    };
    await expect(w.relocation.export(FERRET, (await w.offer()).offer)).rejects.toThrow(
      'the working tree changed during the move',
    );
    expect(w.ferrets.calls).toContain('resume');
  });
});

describe('a working tree that changes after its files were read', () => {
  test('a HEAD that moved by the time the last file was read refuses the export', async () => {
    const w = await world({
      wrapTree: real => ({
        ...real,
        read: async (path, limit) => {
          const content = await real.read(path, limit);
          moveSourceHead(w.fixture, { head: 'e'.repeat(40) });
          return content;
        },
      }),
    });
    await expect(w.relocation.export(FERRET, (await w.offer()).offer)).rejects.toThrow(
      'the working tree changed during the move',
    );
  });
});

describe('a secret that is known to the machine', () => {
  test('a value in a file that would move refuses the export, naming the secret and the file but never the value', async () => {
    const w = await world({
      knownSecrets: new Map([['DEPLOY_TOKEN', 'tok-planted-0042']]),
      extra: { 'attachments/notes.txt': 'the token is tok-planted-0042' },
    });
    const refused = await refusal(w.relocation.export(FERRET, (await w.offer()).offer));
    expect(refused.code).toBe('secret_in_move');
    expect(refused.message).toContain('DEPLOY_TOKEN');
    expect(refused.message).not.toContain('tok-planted-0042');
  });

  test('a daemon that cannot inspect for known secrets refuses to move anything at all', async () => {
    const w = await world({
      redaction: { read: async work => await work({ text: text => text, cells: grid => grid, lines: lines => lines }) },
    });
    await expect(w.relocation.export(FERRET, (await w.offer()).offer)).rejects.toThrow();
    expect(w.ferrets.calls).toContain('resume');
  });
});

describe('what the importer does at its own edges', () => {
  test('a ferret on a detached HEAD is imported on a detached working tree, with no branch to collide', async () => {
    const w = await world();
    moveSourceHead(w.fixture, { branch: undefined });
    const t = await targetWorld({}, w.fixture.remote);
    const { offerId, header } = await t.carry(w);
    const done = await t.importer.import(offerId, { header, sourceDaemonId: header.sourceDaemonId });
    expect(memoryTreeAt(done.folder)?.branch).toBeUndefined();
  });

  test('a clone folder that already holds the repository’s name is refused at the preflight', async () => {
    const w = await world();
    const t = await targetWorld(
      { project: false, accounts: 1, wrapCheckout: (real): Checkout => ({ ...real, isFree: async () => false }) },
      w.fixture.remote,
    );
    const needs = (await w.relocation.preflight(FERRET, (await w.offer()).offer)).needs;
    const offer = await t.offers.open();
    const looked = await t.importer.preflight(offer.offerId, { needs, cloneInto: '/clones' });
    expect(looked.ok).toBe(false);
    expect(looked.refusals.join(' ')).toContain('already exists, so the project cannot be cloned there');
  });

  test('a failure whose quarantine cannot be removed says where it was left', async () => {
    const w = await world();
    const t = await targetWorld(
      {
        wrapCheckout: (real): Checkout => ({
          ...real,
          prepare: async (source, folder) => ({
            ...(await real.prepare(source, folder)),
            cleanup: async () => {
              throw new CheckoutError('stuck');
            },
          }),
          addWorktree: async () => {
            throw new CheckoutError('injected');
          },
        }),
      },
      w.fixture.remote,
    );
    const { offerId, header } = await t.carry(w);
    const refused = await refusal(t.importer.import(offerId, { header, sourceDaemonId: header.sourceDaemonId }));
    expect(refused.code).toBe('cleanup_failed');
    expect(refused.message).toContain('the move failed and its quarantine could not be removed');
    expect(t.started).toEqual([]);
  });

  test('a bundle is opened only for the source machine the person chose', async () => {
    const w = await world();
    const t = await targetWorld({}, w.fixture.remote);
    const { offerId, header } = await t.carry(w);
    const refused = await refusal(t.importer.import(offerId, { header, sourceDaemonId: 'fy_daemon_someone_else' }));
    expect(refused.code).toBe('bundle_refused');
    expect(refused.message).toContain('not signed by the source machine you chose');
    expect(t.started).toEqual([]);
  });
});
