import { expect, test } from 'bun:test';
import { removeInFolderLease } from '../../daemon/lib/scratch-purge-lease.ts';

test.each(['entries', 'elapsed'])('yields on the %s budget without restarting the native walk', async budget => {
  let held = false,
    proofs = 0,
    runs = 0,
    deleted = 0,
    yields = 0,
    now = 0;
  await removeInFolderLease({
    withLease: async run => {
      expect(held).toBe(false);
      held = true;
      try {
        await run();
      } finally {
        held = false;
      }
    },
    prove: async () => {
      expect(held).toBe(true);
      proofs += 1;
    },
    monotonicMs: () => now,
    cooperate: async () => {
      expect(held).toBe(false);
      yields += 1;
    },
    remove: async veto => {
      runs += 1;
      for (let entry = 0; entry < 520; entry += 1) {
        if (budget === 'elapsed') now += 125;
        await veto();
        expect(held).toBe(true);
        deleted += 1;
      }
    },
  });
  expect(runs).toBe(1);
  expect(deleted).toBe(520);
  expect(yields).toBeGreaterThan(0);
  expect(proofs).toBe(yields + 1);
});

test.each(['proof', 'lease', 'cooperate'])('a %s refusal aborts a paused native walk and closes it', async refusal => {
  let acquisitions = 0,
    closed = false,
    deleted = 0;
  await expect(
    removeInFolderLease({
      withLease: async run => {
        acquisitions += 1;
        if (refusal === 'lease' && acquisitions === 2) throw new Error('busy');
        await run();
      },
      prove: async () => {
        if (refusal === 'proof' && acquisitions === 2) throw new Error('busy');
      },
      cooperate: async () => {
        if (refusal === 'cooperate') throw new Error('busy');
      },
      monotonicMs: () => 0,
      remove: async veto => {
        try {
          for (let entry = 0; entry < 520; entry += 1) {
            await veto();
            deleted += 1;
          }
        } finally {
          closed = true;
        }
      },
    }),
  ).rejects.toThrow('busy');
  expect(closed).toBe(true);
  expect(deleted).toBe(256);
});

test('a native refusal releases the lease and preserves the original error', async () => {
  let held = false;
  await expect(
    removeInFolderLease({
      withLease: async run => {
        held = true;
        try {
          await run();
        } finally {
          held = false;
        }
      },
      prove: async () => {},
      cooperate: async () => {},
      monotonicMs: () => 0,
      remove: async () => {
        throw new Error('identity changed');
      },
    }),
  ).rejects.toThrow('identity changed');
  expect(held).toBe(false);
});
