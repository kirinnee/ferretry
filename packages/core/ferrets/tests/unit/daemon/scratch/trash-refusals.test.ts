import { describe, expect, test } from 'bun:test';
import { answering, saying } from '../../../support/daemon/trash-authorization.ts';
import {
  BASE,
  CONVERSATION,
  DAY,
  SESSION,
  SLUG,
  T0,
  UNIT,
  owner,
  world,
} from '../../../support/daemon/scratch-world.ts';
import { SCRATCH_ENDED_KEEP_MS } from '../../../../daemon/lib/scratch/policy.ts';

const yes = answering(async () => true);

/** Every refusal leaves the folder where it was and writes nothing that could be read as a move. */
const untouched = (w: ReturnType<typeof world>, path = UNIT) => {
  expect(w.nodes.has(path)).toBe(true);
  expect(w.log.filter(line => line.startsWith('move') || line.startsWith('remove'))).toEqual([]);
  expect(w.doc.trash).toEqual([]);
};

describe('a folder with no proved owner is never moved', () => {
  for (const [name, path] of [
    ['the base', BASE],
    ['a project slug folder', `${BASE}/${SLUG}`],
    ['`s` itself', `${BASE}/s`],
    ['briefs', `${BASE}/briefs`],
    ['heavy', `${BASE}/heavy`],
    ['a path inside a unit', `${UNIT}/scratchpad`],
    ['a path with `..`', `${BASE}/${SLUG}/../briefs`],
    ['another user base', `/tmp/claude-1001/${SLUG}/${CONVERSATION}`],
    ['a conversation folder of the wrong shape', `${BASE}/${SLUG}/not-a-uuid`],
    ['a session folder of the wrong shape', `${BASE}/s/12345`],
    ['a relative path', `${SLUG}/${CONVERSATION}`],
  ] as const) {
    test(name, async () => {
      const w = world();
      w.nodes.set(path, { kind: 'directory', identity: '7:9', scan: { ok: true, newestMs: T0 } });
      await expect(w.trash.trash(w.request(path), yes)).rejects.toThrow('not a scratch folder');
      expect(w.log).toEqual([]);
    });
  }

  test('a conversation of another ferret', async () => {
    const other = `${BASE}/${SLUG}/99999999-2222-3333-4444-555555555555`;
    const w = world();
    w.nodes.set(other, { kind: 'directory', identity: '7:9', scan: { ok: true, newestMs: T0 } });
    await expect(w.trash.trash(w.request(other), yes)).rejects.toThrow("not this ferret's");
    untouched(w);
  });

  test('a slug that is not the ferret folder', async () => {
    const w = world({ facts: [owner({ folder: '/work/elsewhere' })] });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow("not this ferret's");
    untouched(w);
  });

  test('a ferret with no conversation recorded', async () => {
    const w = world({ facts: [owner({ conversation: undefined })] });
    expect(await w.trash.candidates()).toEqual([]);
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow("not this ferret's");
    untouched(w);
  });

  test('a ferret that is not in the roster', async () => {
    const w = world({ facts: [] });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('no ended, archived owner');
    untouched(w);
  });

  test('two ferrets that name one conversation', async () => {
    const w = world({ facts: [owner(), owner({ id: 'twin', state: 'idle', endedAtMs: undefined })] });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('another ferret names the same conversation');
    untouched(w);
  });

  test('a roster that could not be read in full', async () => {
    const w = world();
    w.setComplete(false);
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('could not all be read');
    untouched(w);
  });

  test('a changed end time', async () => {
    const w = world();
    await expect(w.trash.trash(w.request(UNIT, 'ended1', new Date(T0 + 1000).toISOString()), yes)).rejects.toThrow(
      'the owner changed',
    );
    untouched(w);
  });
});

describe('an owner that has not provably ended is never enough', () => {
  const cases: readonly [string, Partial<ReturnType<typeof owner>>][] = [
    ['a running ferret', { state: 'busy', endedAtMs: undefined }],
    ['a ferret that stopped without an end time', { endedAtMs: undefined }],
    ['an end time that is not a number', { endedAtMs: Number.NaN }],
    ['not archived (pinned, on a task or on an open agenda item)', { archived: false }],
    ['an interactive ferret', { mode: 'interactive' }],
    ['a person-started ferret', { birth: 'person' }],
    ['a ferret with no recorded birth', { birth: undefined }],
    ['a ferret on another machine', { machine: 'other' }],
    ['a ferret with no folder here', { folder: undefined }],
    ['an adopted conversation', { adopted: true }],
  ];
  for (const [name, change] of cases)
    test(name, async () => {
      const w = world({ facts: [owner(change)] });
      await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('no ended, archived owner');
      untouched(w);
    });

  test('ended exactly seven days ago', async () => {
    const w = world();
    w.setNow(T0 + SCRATCH_ENDED_KEEP_MS);
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('no ended, archived owner');
    untouched(w);
  });
  test('ended six days ago', async () => {
    const w = world();
    w.setNow(T0 + 6 * DAY);
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('no ended, archived owner');
    untouched(w);
  });
});

describe('what is inside and around the folder', () => {
  test('a .git anywhere inside', async () => {
    const w = world();
    w.nodes.get(UNIT)!.scan = { ok: false, reason: 'a .git is inside' };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('a .git is inside');
    untouched(w);
  });
  test('something written in the last seven days', async () => {
    const w = world();
    w.nodes.get(UNIT)!.scan = { ok: true, newestMs: w.now() - 6 * DAY };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('written in the last seven days');
    untouched(w);
  });
  test('a process with a file open', async () => {
    const w = world();
    w.state.inUse = true;
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('has it open');
    untouched(w);
  });
  test('a host that cannot tell whether a file is open', async () => {
    const w = world();
    w.state.inUse = undefined;
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('this cannot be told');
    untouched(w);
  });
  test('a link where the folder should be', async () => {
    const w = world();
    w.nodes.get(UNIT)!.kind = 'other';
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('not a plain folder');
    untouched(w);
  });
  test('a folder that cannot be read is not a candidate', async () => {
    const w = world();
    w.state.lookFails = () => true;
    expect(await w.trash.candidates()).toEqual([]);
  });
  test('a folder that is not there', async () => {
    const w = world();
    w.nodes.delete(UNIT);
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('not a plain folder');
    expect(w.doc.trash).toEqual([]);
  });
  test('the held name already taken', async () => {
    const w = world();
    w.nodes.set(w.held(), { kind: 'directory', identity: '7:5', scan: { ok: true, newestMs: T0 } });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('held name is taken');
    untouched(w);
  });
});

describe('a third folder at either name is kept', () => {
  test('the folder at its own name is not the recorded one', async () => {
    const w = world();
    await w.trash.trash(w.request(), yes);
    w.nodes.delete(w.held());
    w.nodes.set(UNIT, { kind: 'directory', identity: '7:9', scan: { ok: true, newestMs: T0 } });
    w.setDoc({ ...w.doc, trash: w.doc.trash.map(row => ({ ...row, phase: 'moving' as const })) });
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('not the recorded one');
    expect(w.nodes.has(UNIT)).toBe(true);
  });
});

describe('a session folder is proved only by what was recorded while the ferret lived', () => {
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
    return w;
  };
  test('nothing recorded', async () => {
    const w = withSession();
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow("not this ferret's");
    untouched(w, SESSION);
  });
  test('the folder was swapped after it was recorded (dev:inode differs)', async () => {
    const w = withSession();
    w.setDoc({ seen: [{ ...recorded, inode: '999' }], trash: [] });
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow('not the folder that was recorded');
    untouched(w, SESSION);
  });
  test('recorded for another ferret', async () => {
    const w = withSession();
    w.setDoc({ seen: [{ ...recorded, ferret: 'someone-else' }], trash: [] });
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow("not this ferret's");
    untouched(w, SESSION);
  });
  test('claimed by two ferrets (a fork)', async () => {
    const w = withSession();
    w.setDoc({ seen: [recorded, { ...recorded, ferret: 'fork' }], trash: [] });
    await expect(w.trash.trash(w.request(SESSION), yes)).rejects.toThrow('not recorded for one ferret');
    untouched(w, SESSION);
  });
});

describe('authorization and the journal', () => {
  test('a caller that says no moves nothing', async () => {
    const w = world();
    await expect(
      w.trash.trash(
        w.request(),
        answering(async () => false),
      ),
    ).rejects.toThrow('no longer authorized');
    untouched(w);
  });
  test('a caller whose answer throws moves nothing', async () => {
    const w = world();
    const broken = { confirm: async () => Promise.reject(new Error('read failed')), authorized: () => true };
    await expect(w.trash.trash(w.request(), broken)).rejects.toThrow('no longer authorized');
    untouched(w);
  });
  test('permission withdrawn between the proofs and the rename keeps the folder and clears the journal', async () => {
    const w = world();
    let allowed = true;
    // The open-file proof is the last awaited step before the rename: it takes the permission away.
    w.state.onInUse = () => {
      allowed = false;
    };
    await expect(
      w.trash.trash(
        w.request(),
        saying(() => allowed),
      ),
    ).rejects.toThrow('no longer authorized');
    untouched(w);
  });
  test('a caller whose synchronous answer throws is a no', async () => {
    const w = world();
    const broken = {
      confirm: async () => true,
      authorized: (): boolean => {
        throw new Error('cannot read');
      },
    };
    await expect(w.trash.trash(w.request(), broken)).rejects.toThrow('no longer authorized');
    untouched(w);
  });
  test('permission withdrawn at the rename leaves the journal when it cannot be settled either', async () => {
    const w = world();
    let allowed = true;
    w.state.beforePermit = () => {
      allowed = false;
      w.state.readFails = true;
    };
    await expect(
      w.trash.trash(
        w.request(),
        saying(() => allowed),
      ),
    ).rejects.toThrow('no longer authorized');
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.doc.trash.map(row => row.phase)).toEqual(['moving']);
  });
  test('a journal that cannot be written moves nothing', async () => {
    const w = world();
    w.state.registryWriteFails = () => true;
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('journal unavailable');
    untouched(w);
  });
  test('the folder swapped for another between the proof and the rename moves nothing', async () => {
    const w = world();
    const real = w.nodes.get(UNIT)!;
    w.state.onInUse = asked => {
      if (asked === 2) w.nodes.set(UNIT, { ...real, identity: '7:555' });
    };
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('changed');
    expect(w.nodes.has(w.held())).toBe(false);
  });
  test('a rename that fails for any other reason leaves the journal for the next settle, never a half-move', async () => {
    const w = world();
    w.state.failMoveWith = new Error('disk gone');
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('disk gone');
    expect(w.nodes.has(UNIT)).toBe(true);
    expect(w.doc.trash.map(row => row.phase)).toEqual(['moving']);
    // The next call settles it: the folder is still at its own name, so the journal is closed.
    w.state.failMoveWith = undefined;
    await expect(w.trash.trash(w.request(), yes)).rejects.toThrow('interrupted move abandoned; folder kept');
    expect(w.doc.trash).toEqual([]);
    await w.trash.trash(w.request(), yes);
    expect(w.nodes.has(w.held())).toBe(true);
  });
});
