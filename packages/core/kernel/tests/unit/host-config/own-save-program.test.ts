/**
 * WHO CONFIRMS A SETTING THAT RUNS A PROGRAM (4663 with 4922): the person's own save (`writeAsOwner`) takes BOTH rules at once. A
 * program a ferret's file runs is held for the owner (`heldForAgents`); a loosening of the person's own asks for the passkey before
 * it writes (`ownSave`). One made-up setting that has both. The person is never held for their own program and never asked twice;
 * a ferret is held and nobody asks Gate for a passkey on its behalf.
 */
import { describe, expect, test } from 'bun:test';
import { z } from 'zod';
import type { Admission, ConfigAccessVerdict } from '../../../contract/bound.ts';
import { jsonResponse } from '../../../contract/http.ts';
import { defineConfig } from '../../../contract/index.ts';
import type { CallStanding } from '../../../contract/route.ts';
import { type CallScope, runInCall } from '../../../host/call-scope.ts';
import { claimedOwnSaves, configWriteJudge, PasskeyAsked } from '../../../host/config/own-save.ts';
import { createConfigFiles } from '../../../host/config/service.ts';
import { createMemoryHostFs } from '../../../host/state/memory-fs.ts';
import { captureLog, HOME, manualClock } from './support.ts';

/** `limit` above what is in effect loosens; `command` is a program a ferret may not start without the owner. */
const programDef = defineConfig({
  file: 'runner.yaml',
  schema: z.strictObject({ limit: z.number().int().default(10), command: z.string().optional() }),
  axis: 'configure',
  loosens: (before, after) =>
    after.limit > (before?.limit ?? 10) ? [`raises the limit from ${before?.limit ?? 10} to ${after.limit}`] : [],
  heldForAgents: (before, after) =>
    after?.command !== undefined && after.command !== before?.command
      ? [{ words: `a setting will start “${after.command}”`, plain: 'a setting that starts a program' }]
      : [],
});

const ASK: ConfigAccessVerdict = {
  allowed: false,
  response: jsonResponse(
    {
      error: 'it needs a passkey',
      code: 'grant_step_up_required',
      demand: { capability: 'fleet', axis: 'configure', act: 'loosen-config' },
    },
    403,
  ),
};
/** Gate never asks a ferret for a passkey: it refuses it, which is no step-up. */
const FORBIDDEN: ConfigAccessVerdict = {
  allowed: false,
  response: jsonResponse({ error: 'no', code: 'forbidden' }, 403),
};
const PERSON: CallScope = { actor: 'owner-tools', standing: {} as CallStanding };
const FERRET: CallScope = { actor: 'ferret', standing: {} as CallStanding };

type Asked = { readonly actor?: string; readonly sentences: readonly string[] };

/**
 * Gate's two answers, as it gives them: who is calling (a sentence-less question) is answered 'apply' for the person only; a
 * loosening is 'apply' only once the passkey is proved.
 */
function world(gate: { write: (input: Asked) => 'apply' | 'hold'; confirm: (input: Asked) => ConfigAccessVerdict }) {
  const fs = createMemoryHostFs();
  const asked: string[] = [];
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock: manualClock(),
    log: captureLog(),
    binary: 'fy',
    defs: [{ plugin: 'runner', def: programDef }],
    judge: configWriteJudge(
      () =>
        ({
          judgeConfigWrite: (input: Asked) => gate.write(input),
          judgeConfigAccess: (input: Asked) => {
            const verdict = gate.confirm(input);
            if (verdict === ASK) asked.push('passkey');
            return verdict;
          },
        }) as unknown as Admission,
    ),
  });
  const claims: { path: string; settled: string | undefined }[] = [];
  const port = claimedOwnSaves(files.port('runner'), {
    writing: (_by, path) => etag => void claims.push({ path, settled: etag }),
  });
  return { fs, files, port, claims, asked, disk: (path: string) => fs.snapshot().get(`${HOME}/config/${path}`) };
}

const both = { patch: { limit: 50, command: 'run-it' } };
const failure = async (act: Promise<unknown>): Promise<unknown> =>
  await act.then(
    () => undefined,
    (error: unknown) => error,
  );

describe('the person’s own save of a setting that runs a program', () => {
  test('a: a program AND a loosening ask the passkey first (nothing written), and with the passkey nothing waits', async () => {
    let proved = false;
    const h = world({
      write: input => (input.sentences.length === 0 || proved ? 'apply' : 'hold'),
      confirm: input => (input.actor === 'ferret' ? FORBIDDEN : ASK),
    });
    await h.files.reload();
    const save = async () =>
      await runInCall(PERSON, async () => await h.port.writeAsOwner(programDef, undefined, both));
    const asked = await failure(save());
    expect(asked).toBeInstanceOf(PasskeyAsked);
    expect(asked).toMatchObject({ status: 403, code: 'grant_step_up_required' });
    expect(h.disk('runner.yaml')).toBeUndefined();
    expect(h.files.writer().held()).toEqual([]);
    proved = true;
    expect((await save()).kind).toBe('written');
    expect(h.port.file(programDef)).toMatchObject({ limit: 50, command: 'run-it' });
    expect(h.files.writer().held()).toEqual([]);
  });

  test('b: only the program: in effect at once, and no passkey is asked', async () => {
    const h = world({
      write: input => (input.sentences.length === 0 ? 'apply' : 'hold'),
      confirm: input => (input.actor === 'ferret' ? FORBIDDEN : ASK),
    });
    await h.files.reload();
    const saved = await runInCall(
      PERSON,
      async () => await h.port.writeAsOwner(programDef, undefined, { patch: { command: 'run-it' } }),
    );
    expect(saved.kind).toBe('written');
    expect(h.port.file(programDef)?.command).toBe('run-it');
    expect(h.files.writer().held()).toEqual([]);
    expect(h.asked).toEqual([]);
  });

  test('c: a ferret through the same port waits, no passkey is asked and the edit is nobody’s own save', async () => {
    const h = world({ write: () => 'hold', confirm: input => (input.actor === 'ferret' ? FORBIDDEN : ASK) });
    await h.files.reload();
    const saved = await runInCall(FERRET, async () => await h.port.writeAsOwner(programDef, undefined, both));
    expect(saved.kind).toBe('held');
    expect(h.port.file(programDef)?.command).toBeUndefined();
    expect(h.files.writer().held()).toHaveLength(1);
    expect(h.asked).toEqual([]);
    expect(h.claims).toEqual([]);
  });

  test('c2: a ferret that loosens ONLY the other setting waits as well, and Gate is never asked for a passkey for it', async () => {
    const h = world({ write: () => 'hold', confirm: input => (input.actor === 'ferret' ? FORBIDDEN : ASK) });
    await h.files.reload();
    const saved = await runInCall(
      FERRET,
      async () => await h.port.writeAsOwner(programDef, undefined, { patch: { limit: 50 } }),
    );
    expect(saved.kind).toBe('held');
    expect(h.port.file(programDef)?.limit ?? 10).toBe(10);
    expect(h.asked).toEqual([]);
  });

  test('d: a person’s WHOLE text over a change that waits is held too, and no passkey proof is claimed for it', async () => {
    const h = world({ write: () => 'hold', confirm: input => (input.actor === 'ferret' ? FORBIDDEN : ASK) });
    await h.files.reload();
    // A ferret's write puts a program on the waiting list…
    const waiting = await h.files
      .writer()
      .write({ plugin: 'runner', def: programDef }, 'command: run-it\n', { byAgent: true });
    expect(waiting.kind).toBe('held');
    // …and the person's whole text over it (the kernel's own writer, no plugin in between) waits with it.
    const whole = await h.files.writer().write({ plugin: 'runner', def: programDef }, 'limit: 10\ncommand: other\n', {
      byPerson: true,
    });
    expect(whole.kind).toBe('held');
    expect(h.port.file(programDef)?.command).toBeUndefined();
    expect(h.asked).toEqual([]);
    expect(h.claims).toEqual([]);
  });
});
