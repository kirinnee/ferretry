import { describe, expect, test } from 'bun:test';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import { CONVERSATION, DAY, SESSION, T0, UNIT, owner, world } from '../../../support/daemon/scratch-world.ts';
import { SCRATCH_TRASH_KEEP_MS } from '../../../../daemon/lib/scratch/policy.ts';

const yes = answering(async () => true);

describe('the happy path', () => {
  test('a provable, ended, old, quiet folder is journalled, moved and held; nothing is deleted yet', async () => {
    const w = world();
    const moved = await w.trash.trash(w.request(), yes);
    expect(moved).toMatchObject({ path: UNIT, owner: 'ended1', phase: 'held' });
    expect(Date.parse(moved.expiresAt) - Date.parse(moved.trashedAt)).toBe(SCRATCH_TRASH_KEEP_MS);
    expect(w.nodes.has(UNIT)).toBe(false);
    expect(w.nodes.has(w.held())).toBe(true);
    expect(w.doc.trash).toHaveLength(1);
    expect(w.doc.trash[0]).toMatchObject({ device: '7', inode: '100', conversation: CONVERSATION, phase: 'held' });
    expect(w.log).toEqual([`move ${UNIT} -> ${w.held()}`]);
    expect(await w.trash.list()).toEqual([moved]);
  });

  test('the candidate read lists only the provable folder that exists', async () => {
    const w = world();
    expect(await w.trash.candidates()).toEqual([{ path: UNIT, owner: 'ended1', endedAt: new Date(T0).toISOString() }]);
    w.nodes.delete(UNIT);
    expect(await w.trash.candidates()).toEqual([]);
  });

  test('the candidate read lists nothing when a ferret cannot be read, and not a folder already held', async () => {
    const w = world();
    w.setComplete(false);
    expect(await w.trash.candidates()).toEqual([]);
    w.setComplete(true);
    await w.trash.trash(w.request(), yes);
    expect(await w.trash.candidates()).toEqual([]);
  });

  test('a candidate whose owner is blocked is not listed, nor is a young or running one', async () => {
    const w = world({ facts: [owner({ state: 'busy', endedAtMs: undefined })] });
    expect(await w.trash.candidates()).toEqual([]);
  });

  test('a session folder recorded while the ferret lived is held the same way', async () => {
    const w = world();
    w.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
    w.setDoc({
      seen: [
        {
          ferret: 'ended1',
          conversation: CONVERSATION,
          path: SESSION,
          device: '7',
          inode: '200',
          seenAt: new Date(T0).toISOString(),
        },
      ],
      trash: [],
    });
    expect((await w.trash.candidates()).map(row => row.path).sort()).toEqual([SESSION, UNIT].sort());
    expect(await w.trash.trash(w.request(SESSION), yes)).toMatchObject({ path: SESSION, phase: 'held' });
  });

  test('a session folder belongs to its conversation, so another ferret naming that conversation (live or stopped) keeps it, at the move and during the hold', async () => {
    for (const other of [
      owner({ id: 'b', state: 'busy', endedAtMs: undefined, mode: 'interactive', archived: false }),
      owner({ id: 'b', mode: 'interactive', archived: false, endedAtMs: T0 + DAY }),
    ]) {
      const moving = world({ facts: [owner(), other] });
      moving.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
      moving.setDoc({
        seen: [
          {
            ferret: 'ended1',
            conversation: CONVERSATION,
            path: SESSION,
            device: '7',
            inode: '200',
            seenAt: new Date(T0).toISOString(),
          },
        ],
        trash: [],
      });
      await expect(moving.trash.trash(moving.request(SESSION), yes)).rejects.toThrow('names the same conversation');
      expect(moving.nodes.has(SESSION)).toBe(true);
      const holding = world();
      holding.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
      holding.setDoc({
        seen: [
          {
            ferret: 'ended1',
            conversation: CONVERSATION,
            path: SESSION,
            device: '7',
            inode: '200',
            seenAt: new Date(T0).toISOString(),
          },
        ],
        trash: [],
      });
      await holding.trash.trash(holding.request(SESSION), yes);
      holding.advance(SCRATCH_TRASH_KEEP_MS);
      holding.setFacts([owner(), other]);
      await holding.trash.purge(yes);
      expect(holding.state.deletes).toBe(0);
      // Another ferret naming the conversation: the folder goes back to its name instead of staying hidden.
      expect(holding.nodes.has(SESSION)).toBe(true);
      expect(holding.doc.trash).toEqual([]);
    }
  });

  test('a recorded row that names another conversation than the folder is named for (a copy) proves nothing', async () => {
    const w = world({ facts: [owner({ conversation: '99999999-2222-3333-4444-555555555555' })] });
    w.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
    w.setDoc({
      seen: [
        {
          ferret: 'ended1',
          conversation: '99999999-2222-3333-4444-555555555555',
          path: SESSION,
          device: '7',
          inode: '200',
          seenAt: new Date(T0).toISOString(),
        },
      ],
      trash: [],
    });
    expect((await w.trash.candidates()).map(row => row.path)).not.toContain(SESSION);
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow('is not the one this folder is named for');
    expect(w.nodes.has(SESSION)).toBe(true);
  });

  test('a repeat request for a held folder reports it; it does not move it twice', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    expect(await w.trash.trash(w.request(), yes)).toMatchObject({ phase: 'held' });
    expect(w.log.filter(line => line.startsWith('move'))).toHaveLength(1);
  });
});

describe('after the rename the folder is looked at again', () => {
  test('a file that lands in it before it is held sends it back', async () => {
    const w = world();
    w.state.afterMove = () => {
      w.nodes.get(w.held())!.scan = { ok: true, newestMs: w.now() };
    };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('put back and kept');
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.doc.trash).toEqual([]);
    expect(w.log.some(line => line.startsWith('put'))).toBe(true);
  });
  test('a process that opened it in the meantime sends it back', async () => {
    const w = world();
    w.state.afterMove = () => {
      w.state.inUse = true;
    };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('put back and kept');
    expect(w.nodes.has(UNIT)).toBe(true);
  });
  test('a .git that appears sends it back', async () => {
    const w = world();
    w.state.afterMove = () => {
      w.nodes.get(w.held())!.scan = { ok: false, reason: 'a .git is inside' };
    };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('put back and kept');
  });
  test('a crash after the rename: the next settle holds it', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    // Rewind the journal to "moving", as a crash between the rename and the receipt leaves it.
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'moving' as const })) });
    expect(await w.trash.trash(w.request(), yes)).toMatchObject({ phase: 'held' });
  });
  test('a folder gone before it could be held closes the row', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.nodes.delete(w.held());
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'moving' as const })) });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('abandoned');
    expect(w.doc.trash).toEqual([]);
    expect(w.log.some(line => line.includes('gone before it could be held'))).toBe(true);
  });
  test('a third folder at the held name is kept, not touched', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.nodes.get(w.held())!.identity = '7:999';
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'moving' as const })) });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('holds something else');
    expect(w.nodes.has(w.held())).toBe(true);
  });
});

describe('restore', () => {
  test('puts a held folder back under its own name', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    await w.trash.restore(UNIT);
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.nodes.has(w.held())).toBe(false);
    expect(w.doc.trash).toEqual([]);
  });
  test('refuses when the name was taken again, and keeps the trash', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.nodes.set(UNIT, { kind: 'directory', identity: '7:42', scan: { ok: true, newestMs: T0 } });
    await expect(w.trash.restore(UNIT)).rejects.toThrow('original name is not free');
    expect(w.nodes.has(w.held())).toBe(true);
    expect(w.doc.trash).toHaveLength(1);
  });
  test('refuses what is not held, and what is being purged', async () => {
    const w = world();
    await expect(w.trash.restore(UNIT)).rejects.toThrow('not restorable');
    await w.trash.trash(w.request(), yes);
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'purging' as const })) });
    await expect(w.trash.restore(UNIT)).rejects.toThrow('not restorable');
  });
  test('refuses when nothing is held under the name', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.nodes.delete(w.held());
    await expect(w.trash.restore(UNIT)).rejects.toThrow('nothing is held');
  });
  test('an interrupted restore is finished by the next settle', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'restoring' as const })) });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('abandoned');
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.doc.trash).toEqual([]);
  });
});

describe('purge', () => {
  const held = async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    return w;
  };

  test('nothing is deleted before the trash day is over', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS - 1);
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.nodes.has(w.held())).toBe(true);
  });

  test('after the day it is removed, receipt by receipt, and the row is closed', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(3);
    expect(w.nodes.has(w.held())).toBe(false);
    expect(w.doc.trash).toEqual([]);
    expect(w.log.at(-1)).toBe(`remove ${w.held()}`);
  });

  test('a caller that says no deletes nothing, and a throwing caller too', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    await w.trash.purge(answering(async () => false));
    await w.trash.purge({ confirm: async () => Promise.reject(new Error('x')), authorized: () => true });
    expect(w.state.deletes).toBe(0);
    expect(w.doc.trash).toHaveLength(1);
  });

  test('a journal that cannot be written deletes nothing, and the folder stays restorable', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.state.registryWriteFails = next => next.trash.some(row => row.phase === 'purge-pending');
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.nodes.has(w.held())).toBe(true);
    w.state.registryWriteFails = undefined;
    await w.trash.restore(UNIT);
    expect(w.nodes.has(UNIT)).toBe(true);
  });

  test('permission lost while the proofs run writes no journal and deletes nothing', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    let allowed = true;
    w.state.onInUse = () => {
      allowed = false;
    };
    await w.trash.purge(saying(() => allowed));
    expect(w.doc.trash.map(row => row.phase)).toEqual(['held']);
    expect(w.state.deletes).toBe(0);
  });

  test('permission lost halfway stops there; the next purge resumes the walk and finishes', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    let allowed = true;
    const first = saying(() => allowed);
    const base = w.state.purgeEntries;
    // Revoke after the first delete's receipt: the rest of the walk is stopped by `permit`.
    const stop = setInterval(() => undefined, 1000);
    try {
      w.state.onInUse = undefined;
      w.state.purgeEntries = ['one', 'two', 'three'];
      const original = w.trash;
      let deleted = 0;
      Object.defineProperty(w.state, 'deletes', {
        get: () => deleted,
        set: value => {
          deleted = value;
          if (value === 1) allowed = false;
        },
        configurable: true,
      });
      await original.purge(first);
    } finally {
      clearInterval(stop);
    }
    expect(w.nodes.has(w.held())).toBe(true);
    expect(w.doc.trash.map(row => row.phase)).toEqual(['purging']);
    // "Restart": a new call, permission back. The walk is reopened as a continued one.
    allowed = true;
    w.state.purgeEntries = base;
    await w.trash.purge(first);
    expect(w.log.some(line => line.startsWith('remove resumed'))).toBe(true);
    expect(w.nodes.has(w.held())).toBe(false);
    expect(w.doc.trash).toEqual([]);
  });

  test('an open file keeps it, and a host that cannot tell too', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.state.inUse = true;
    await w.trash.purge(yes);
    w.state.inUse = undefined;
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.log.filter(line => line.startsWith('kept')).length).toBe(2);
  });

  test('a .git that appeared keeps it', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.nodes.get(w.held())!.scan = { ok: false, reason: 'a .git is inside' };
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
  });

  test('the held folder swapped for another is never removed', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.nodes.get(w.held())!.identity = '7:999';
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.log.some(line => line.includes('holds something else'))).toBe(true);
  });

  test('an owner that is running again gets its folder back instead of losing it', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.setFacts([owner({ state: 'busy', endedAtMs: undefined })]);
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.doc.trash).toEqual([]);
  });
  test('an owner running again whose name is already taken keeps the trash untouched', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.setFacts([owner({ state: 'busy', endedAtMs: undefined })]);
    w.nodes.set(UNIT, { kind: 'directory', identity: '7:42', scan: { ok: true, newestMs: T0 } });
    await w.trash.purge(yes);
    expect(w.state.deletes).toBe(0);
    expect(w.nodes.has(w.held())).toBe(true);
    expect(w.doc.trash).toHaveLength(1);
  });

  describe('the owner is proved again as the last step before the first delete', () => {
    const kept = async (change: (w: Awaited<ReturnType<typeof held>>) => void) => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      change(w);
      await w.trash.purge(yes);
      expect(w.state.deletes).toBe(0);
      expect(w.nodes.has(w.held())).toBe(true);
      expect(w.doc.trash).toHaveLength(1);
      return w;
    };
    test('a running owner with the roster incomplete keeps it (unknown is not proof)', async () => {
      await kept(w => {
        w.setFacts([owner({ state: 'busy', endedAtMs: undefined })]);
        w.setComplete(false);
      });
    });
    test('an owner revived, run and stopped again keeps it (a changed end time is no proof)', async () => {
      await kept(w2 => w2.setFacts([owner({ endedAtMs: T0 + 5 * DAY })]));
    });
    test('an owner pinned, or put on a task, during the hold gets its folder back instead of hiding', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      w.setFacts([owner({ archived: false })]);
      await w.trash.purge(yes);
      expect(w.state.deletes).toBe(0);
      expect(w.nodes.has(UNIT)).toBe(true);
      expect(w.doc.trash).toEqual([]);
    });
    test('a put-back that lost the race to a re-made original is held again, not stuck', async () => {
      const w = await held();
      w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'restoring' as const })) });
      w.nodes.set(UNIT, { kind: 'directory', identity: '7:42', scan: { ok: true, newestMs: T0 } });
      await w.trash.purge(yes);
      expect(w.doc.trash.map(row => row.phase)).toEqual(['held']);
      expect(w.nodes.has(w.held())).toBe(true);
      expect(w.state.deletes).toBe(0);
    });
    test('an owner stopped again at another time keeps it even when archived', async () => {
      await kept(w => w.setFacts([owner({ endedAtMs: T0 + 1000 })]));
    });
    test('an owner no longer in the roster keeps it: absence is not proof', async () => {
      await kept(w => w.setFacts([]));
    });
    test('two records for one owner keep it', async () => {
      await kept(w => w.setFacts([owner(), owner()]));
    });
    test('an owner revived during the open-file check loses nothing: the walk stops before its first delete', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      w.state.onInUse = () => w.setFacts([owner({ state: 'busy', endedAtMs: undefined })]);
      await w.trash.purge(yes);
      expect(w.state.deletes).toBe(0);
      expect(w.nodes.has(w.held())).toBe(true);
    });
    test('an owner revived in the middle of a long walk stops it, keeping the rest', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      w.state.msPerDelete = 600;
      w.state.purgeEntries = Array.from({ length: 10 }, (_, index) => `f${String(index)}`);
      const reviving = {
        confirm: async () => {
          if (w.state.deletes >= 3) w.setFacts([owner({ state: 'busy', endedAtMs: undefined })]);
          return true;
        },
        authorized: () => true,
      };
      await w.trash.purge(reviving);
      expect(w.state.deletes).toBeGreaterThan(0);
      expect(w.state.deletes).toBeLessThan(10);
    });
    test('another ferret that names the same conversation during the hold gets the folder put back, nothing deleted', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      w.setFacts([owner(), owner({ id: 'live2', state: 'busy', endedAtMs: undefined })]);
      await w.trash.purge(yes);
      expect(w.state.deletes).toBe(0);
      expect(w.nodes.has(UNIT)).toBe(true);
      expect(w.doc.trash).toEqual([]);
    });
    test('an owner blessed meanwhile gets its folder back, and a blessing list that cannot be read keeps everything', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      await w.trash.purge(yes, async () => new Set(['ended1']));
      expect(w.state.deletes).toBe(0);
      expect(w.nodes.has(UNIT)).toBe(true);
      expect(w.doc.trash).toEqual([]);
      const broken = await held();
      broken.advance(SCRATCH_TRASH_KEEP_MS);
      await broken.trash.purge(yes, async () => {
        throw new Error('blessings damaged');
      });
      expect(broken.state.deletes).toBe(0);
      expect(broken.nodes.has(broken.held())).toBe(true);
    });
    test('an unblessed owner is purged as before', async () => {
      const w = await held();
      w.advance(SCRATCH_TRASH_KEEP_MS);
      await w.trash.purge(yes, async () => new Set(['someone-else']));
      expect(w.state.deletes).toBeGreaterThan(0);
    });
    test('an owner that stopped being provably ended (adopted, on a machine) keeps it', async () => {
      await kept(w => w.setFacts([owner({ adopted: true })]));
      await kept(w => w.setFacts([owner({ machine: 'other' })]));
    });
  });

  test('a held folder that vanished by itself closes its row without retrying forever', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    w.nodes.delete(w.held());
    await w.trash.purge(yes);
    expect(w.doc.trash).toEqual([]);
    expect(w.log.some(line => line.includes('vanished by itself'))).toBe(true);
  });

  test('a purge that is already walking is shared, not started twice', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    await Promise.all([w.trash.purge(yes), w.trash.purge(yes)]);
    expect(w.log.filter(line => line.startsWith('remove'))).toHaveLength(1);
  });

  test('the caller is asked again while a long walk goes on', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    let asked = 0;
    w.state.msPerDelete = 600;
    w.state.purgeEntries = Array.from({ length: 10 }, (_, index) => `f${String(index)}`);
    const slow = {
      confirm: async () => {
        asked += 1;
        return true;
      },
      authorized: () => true,
    };
    await w.trash.purge(slow);
    // Once at the start, once for the row, and again about every second of the walk.
    expect(asked).toBeGreaterThan(4);
    expect(w.nodes.has(w.held())).toBe(false);
  });

  test('a row that was changed under the walk stops it', async () => {
    const w = await held();
    w.advance(SCRATCH_TRASH_KEEP_MS);
    let asked = 0;
    w.state.msPerDelete = 1500;
    const authorization = {
      confirm: async () => {
        asked += 1;
        // After the proofs, someone puts the row back to "moving": the next walk step must stop.
        if (asked > 3) w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'moving' as const })) });
        return true;
      },
      authorized: () => true,
    };
    await w.trash.purge(authorization);
    expect(w.nodes.has(w.held())).toBe(true);
  });
});

describe('recording what a live ferret named', () => {
  const live = [{ id: 'live1', conversation: CONVERSATION }];
  const named = { conversation: CONVERSATION, path: `${SESSION}/scratchpad` };
  const recording = () => {
    const w = world();
    w.state.live = [...live];
    w.state.named = named;
    w.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
    return w;
  };
  test('records the folder, its dev:inode and who named it, once', async () => {
    const w = recording();
    await w.trash.record(yes);
    await w.trash.record(yes);
    expect(w.doc.seen).toHaveLength(1);
    expect(w.doc.seen[0]).toMatchObject({
      ferret: 'live1',
      conversation: CONVERSATION,
      path: SESSION,
      device: '7',
      inode: '200',
    });
  });
  test('a second ferret claiming the same folder is recorded too, so the claim is ambiguous', async () => {
    const w = recording();
    await w.trash.record(yes);
    w.state.live = [{ id: 'fork1', conversation: CONVERSATION }];
    await w.trash.record(yes);
    expect(w.doc.seen.map(row => row.ferret).sort()).toEqual(['fork1', 'live1']);
  });
  for (const [name, change] of [
    ['a transcript of another conversation', { conversation: '99999999-2222-3333-4444-555555555555' }],
    ['a path that is not a scratchpad', { path: `${SESSION}/other` }],
    ['a path outside the base', { path: '/home/x/s/123456789012/scratchpad' }],
    ['a briefs path', { path: '/tmp/claude-1000/briefs/scratchpad' }],
    ['a path with dots', { path: `${SESSION}/../../briefs/scratchpad` }],
    ['a slug conversation folder, not a session', { path: `/tmp/claude-1000/-work-proj/${CONVERSATION}/scratchpad` }],
  ] as const)
    test(`never records ${name}`, async () => {
      const w = recording();
      w.state.named = { ...named, ...change };
      await w.trash.record(yes);
      expect(w.doc.seen).toEqual([]);
    });
  test('never records a session folder named for another conversation: an account move copies the old one under a new id', async () => {
    const w = recording();
    const moved = '99999999-2222-3333-4444-555555555555';
    w.state.live = [{ id: 'live1', conversation: moved }];
    w.state.named = { conversation: moved, path: `${SESSION}/scratchpad` };
    await w.trash.record(yes);
    expect(w.doc.seen).toEqual([]);
  });
  test('never records a folder that is not there, or nothing named', async () => {
    const w = recording();
    w.nodes.delete(SESSION);
    await w.trash.record(yes);
    w.state.named = undefined;
    await w.trash.record(yes);
    expect(w.doc.seen).toEqual([]);
  });
  test('writes nothing when the caller says no', async () => {
    const w = recording();
    await w.trash.record(answering(async () => false));
    expect(w.doc.seen).toEqual([]);
  });
  test('a failing register does not stop the others, and a rotation covers every live ferret', async () => {
    const w = recording();
    w.state.live = Array.from({ length: 60 }, (_, index) => ({
      id: `f${String(index).padStart(2, '0')}`,
      conversation: CONVERSATION,
    }));
    let failing = true;
    w.state.registryWriteFails = () => {
      const was = failing;
      failing = false;
      return was;
    };
    await w.trash.record(yes);
    await w.trash.record(yes);
    expect(new Set(w.doc.seen.map(row => row.ferret)).size).toBeGreaterThan(50);
  });
});

describe('what was recorded goes only with a folder that is gone', () => {
  const recorded = {
    ferret: 'ended1',
    conversation: CONVERSATION,
    path: SESSION,
    device: '7',
    inode: '200',
    seenAt: new Date(T0).toISOString(),
  };
  const withSession = () => {
    const w = world();
    w.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
    w.setDoc({ seen: [recorded], trash: [] });
    return w;
  };
  test('removed: the record is dropped with it', async () => {
    const w = withSession();
    await w.trash.trash(w.request(SESSION), yes);
    expect(w.doc.seen).toHaveLength(1);
    w.advance(SCRATCH_TRASH_KEEP_MS);
    await w.trash.purge(yes);
    expect(w.doc.seen).toEqual([]);
    expect(w.doc.trash).toEqual([]);
  });
  test('restored: the folder is back, so is the proof', async () => {
    const w = withSession();
    await w.trash.trash(w.request(SESSION), yes);
    await w.trash.restore(SESSION);
    expect(w.doc.seen).toHaveLength(1);
  });
  test('never moved: the record stays for the folder that is still there', async () => {
    const w = withSession();
    w.state.failMoveWith = new Error('disk gone');
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow('disk gone');
    w.state.failMoveWith = undefined;
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow('abandoned');
    expect(w.doc.seen).toHaveLength(1);
  });
  test('too many held at once: nothing more is moved', async () => {
    const w = world();
    w.setDoc({
      seen: [],
      trash: Array.from({ length: 2000 }, (_, index) => ({
        ferret: 'x',
        conversation: CONVERSATION,
        path: `/tmp/claude-1000/s/${String(index).padStart(12, '0')}`,
        held: `/tmp/claude-1000/s/.fy-remove-${'a'.repeat(64)}`,
        device: '1',
        inode: '1',
        trashedAt: new Date(T0).toISOString(),
        endedAt: new Date(T0).toISOString(),
        phase: 'held' as const,
      })),
    });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('too many folders');
  });
  test('the record list is capped: a 10,001st folder is not recorded', async () => {
    const w = world();
    w.state.live = [{ id: 'live1', conversation: CONVERSATION }];
    w.state.named = { conversation: CONVERSATION, path: `${SESSION}/scratchpad` };
    w.nodes.set(SESSION, { kind: 'directory', identity: '7:200', scan: { ok: true, newestMs: T0 } });
    w.setDoc({
      seen: Array.from({ length: 10_000 }, (_, index) => ({
        ...recorded,
        ferret: `f${String(index)}`,
        path: `/tmp/claude-1000/s/${String(index).padStart(12, '0')}`,
      })),
      trash: [],
    });
    await w.trash.record(yes);
    expect(w.doc.seen).toHaveLength(10_000);
  });
});
