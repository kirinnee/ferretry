import { describe, expect, test } from 'bun:test';
import type { Admission, ConfigAccessVerdict } from '../../../contract/bound.ts';
import { errorResponse, jsonResponse } from '../../../contract/http.ts';
import type { CallStanding } from '../../../contract/route.ts';
import { type CallScope, runInCall } from '../../../host/call-scope.ts';
import { claimedOwnSaves, configWriteJudge, PasskeyAsked } from '../../../host/config/own-save.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, loginsDef, manualClock, updatesDef } from './support.ts';

const DEMAND = { capability: 'fleet', axis: 'configure', act: 'loosen-config' };
const ASK: ConfigAccessVerdict = {
  allowed: false,
  response: jsonResponse({ error: 'it needs a passkey', code: 'grant_step_up_required', demand: DEMAND }, 403),
};
const NO_GRANT: ConfigAccessVerdict = {
  allowed: false,
  response: errorResponse(403, 'no', 'grant_device_not_granted'),
};

const PERSON: CallScope = { actor: 'owner-tools', standing: {} as CallStanding };
const FERRET: CallScope = { actor: 'ferret', standing: {} as CallStanding };

function world(gate: { write?: () => 'apply' | 'hold'; confirm?: () => ConfigAccessVerdict } | undefined) {
  const fs = createMemoryHostFs();
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [
      { plugin: 'updates', def: updatesDef },
      { plugin: 'updates', def: loginsDef },
    ],
    judge: configWriteJudge(() =>
      gate === undefined
        ? undefined
        : ({ judgeConfigWrite: gate.write, judgeConfigAccess: gate.confirm } as unknown as Admission),
    ),
  });
  const claims: { path: string; settled: string | undefined }[] = [];
  const port = claimedOwnSaves(files.port('updates'), {
    writing: (_by, path) => etag => void claims.push({ path, settled: etag }),
  });
  return { fs, files, port, claims, disk: (path: string) => fs.snapshot().get(`${HOME}/config/${path}`) };
}

const raise = { patch: { limit: 50 } };
const failure = async (act: Promise<unknown>): Promise<unknown> =>
  await act.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('the person’s own save asks for the passkey before it writes', () => {
  test('a raise with no proof is Gate’s own 403 with its demand, the file is untouched and nothing waits', async () => {
    const h = world({ write: () => 'hold', confirm: () => ASK });
    await h.files.reload();
    const asked = await failure(runInCall(PERSON, async () => await h.port.writeAsOwner(updatesDef, undefined, raise)));
    expect(asked).toBeInstanceOf(PasskeyAsked);
    expect(asked).toMatchObject({ status: 403, code: 'grant_step_up_required', extra: { demand: DEMAND } });
    expect((asked as Error).message).toBe(
      'it needs a passkey. Nothing was saved. On a device with no passkey, change it on the computer: fy config show updates.yaml, then fy config write updates.yaml',
    );
    expect(h.disk('updates.yaml')).toBeUndefined();
    expect(h.files.writer().held()).toEqual([]);
    // Settled without an etag: no edit is called the person's, and nobody waits for this write for ever.
    expect(h.claims).toEqual([{ path: 'updates.yaml', settled: undefined }]);
  });

  test('the writer still works after it asked: the same save with a proof is in effect', async () => {
    let proved = false;
    const h = world({ write: () => (proved ? 'apply' : 'hold'), confirm: () => ASK });
    await h.files.reload();
    const save = async () =>
      await runInCall(PERSON, async () => await h.port.writeAsOwner(updatesDef, undefined, raise));
    expect(await failure(save())).toBeInstanceOf(PasskeyAsked);
    proved = true;
    expect((await save()).kind).toBe('written');
    expect(h.port.file(updatesDef)?.limit).toBe(50);
  });

  test('a save that only tightens asks nobody', async () => {
    const h = world({
      write: () => {
        throw new Error('asked');
      },
      confirm: () => ASK,
    });
    await h.files.reload();
    const saved = await runInCall(
      PERSON,
      async () => await h.port.writeAsOwner(updatesDef, undefined, { patch: { limit: 1 } }),
    );
    expect(saved.kind).toBe('written');
  });

  for (const [name, gate] of [
    ['Gate refuses for another reason', { write: () => 'hold' as const, confirm: () => NO_GRANT }],
    [
      'Gate throws',
      {
        write: () => {
          throw new Error('broken');
        },
        confirm: () => ASK,
      },
    ],
    ['there is no Gate', undefined],
  ] as const)
    test(`${name}: held as before, and claimed as the person’s`, async () => {
      const h = world(gate);
      await h.files.reload();
      const saved = await runInCall(PERSON, async () => await h.port.writeAsOwner(updatesDef, undefined, raise));
      expect(saved.kind).toBe('held');
      expect(h.port.file(updatesDef)?.limit ?? 10).toBe(10);
      expect(h.claims).toEqual([{ path: 'updates.yaml', settled: saved.kind === 'held' ? saved.etag : 'none' }]);
    });

  test('a plugin’s plain write never asks: it is held as before and claimed by nobody', async () => {
    const h = world({ write: () => 'hold', confirm: () => ASK });
    await h.files.reload();
    const saved = await runInCall(PERSON, async () => await h.port.write(updatesDef, undefined, raise));
    expect(saved.kind).toBe('held');
    expect(h.claims).toEqual([]);
  });

  test('a form the person filled in (`writeAsCaller`) that has to wait is claimed as the person’s too, and asks no passkey', async () => {
    const h = world({ write: () => 'hold', confirm: () => ASK });
    await h.files.reload();
    const saved = await runInCall(PERSON, async () => await h.port.writeAsCaller(updatesDef, undefined, raise));
    expect(saved.kind).toBe('held');
    expect(h.claims).toEqual([{ path: 'updates.yaml', settled: saved.kind === 'held' ? saved.etag : 'none' }]);
  });

  test('a ferret’s call and a job claim nothing', async () => {
    const h = world({ write: () => 'hold', confirm: () => NO_GRANT });
    await h.files.reload();
    await runInCall(FERRET, async () => await h.port.writeAsOwner(updatesDef, undefined, raise));
    await h.port.writeAsOwner(updatesDef, undefined, { patch: { limit: 60 } });
    expect(h.claims).toEqual([]);
  });

  test('an item of a folder is claimed by its own path, and beside an earlier waiting edit the save claims the new version', async () => {
    const h = world({ write: () => 'apply', confirm: () => ASK });
    await h.files.reload();
    await runInCall(PERSON, async () => await h.port.writeAsOwner(loginsDef, 'work', { patch: { budget: 5 } }));
    expect(h.claims).toEqual([{ path: 'logins/work.yaml', settled: undefined }]);
    h.fs.seed(`${HOME}/config/logins/work.yaml`, 'budget: 90\n');
    await h.files.reload();
    const saved = await runInCall(
      PERSON,
      async () => await h.port.writeAsOwner(loginsDef, 'work', { patch: { model: 'y' } }),
    );
    // The passkey covers the person's change alone: what waited still waits.
    expect(saved).toMatchObject({ kind: 'written', stillHeld: { sentences: ['raises or removes the budget'] } });
    expect(h.port.collection(loginsDef).get('work')).toEqual({ model: 'y', budget: 5 });
    expect(h.claims.at(-1)).toEqual({
      path: 'logins/work.yaml',
      settled: saved.kind === 'written' ? saved.etag : 'none',
    });
  });
});
