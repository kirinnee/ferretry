import { PERSON_ORIGIN, type RunnerHandle } from '../../../../contract/index.ts';
import { afterEach, describe, expect, test } from 'bun:test';
import { chmod, lstat, mkdir, mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import type { RootHandle, RootName, RootsPort } from '@ferretry/kernel/contract';
import { diskRoot, diskSessionsRoot } from '@ferretry/kernel/testing';
import { FileSessionEffectLedger } from '../../../../daemon/adapters/session/effects/file-session-effect-ledger.ts';
import {
  FileSessionEnvironmentStore,
  FileSessionTaskStore,
} from '../../../../daemon/adapters/session/lifecycle/index.ts';
import { SAY_NOTHING } from '../../../../contract/index.ts';
import { WAIT_CLEARED_BY } from '../../../../daemon/lib/session/signal/wait-clearing.ts';
import { SessionFiles, type SessionFilesDeps } from '../../../../daemon/modules/session-files.ts';
import { parseSessionId } from '../../../../daemon/lib/session-id.ts';
import { SessionConfigSchema } from '../../../../daemon/lib/protocol/session.ts';
import type { RegisteredAncestor } from '../../../../daemon/adapters/session/provenance/storage-session-ancestry.ts';
import { WARDEN_LABEL } from '../../../../daemon/lib/session/peers/warden-lifecycle.ts';
import { memoryStorage, sessionConfig, sessionState } from '../../../support/daemon/storage.ts';
import { ok } from '@ferretry/std';
import { FerretConfigFile, FerretHistoryFiles, type FerretRecord } from '../../../../contract/index.ts';
import {
  emptyChildEnvironment,
  FakeHarness,
  FakeRunner,
  fenced,
  ferretId,
  T0,
} from '../../../../contract/testing/index.ts';
import { FerretsService } from '../../../../daemon/lib/ferrets/service.ts';
import { FerretRegistry } from '../../../../daemon/lib/registry/registry.ts';
import { FerretTokenDirectory } from '../../../../daemon/lib/tokens/tokens.ts';
import { createSessionEvent, encodeSessionEvent } from '../../../../daemon/lib/storage/journal.ts';
import { NO_ASKS } from '../../../support/no-asks.ts';
import { liveSession } from '../../../support/daemon/live-session.ts';
import { stopUnconfirmedIn } from '../../../../daemon/lib/ferrets/restart-guards.ts';

const NOW = '2026-11-08T10:00:00.000Z';
const FERRET = parseSessionId('mw7bp88g-50e00159');
const OTHER = parseSessionId('mw7bp88g-aaaa0001');
const parents: string[] = [];

afterEach(async () => {
  for (const parent of parents.splice(0)) await rm(parent, { recursive: true, force: true });
});

const temporary = async (): Promise<string> => {
  const parent = await mkdtemp(`${tmpdir()}/fy-session-files-`);
  parents.push(parent);
  return parent;
};

/** A kernel whose roots port records every `roots.root(name, scope)` call and the handle it answered. */
function recordingKernel(handles: Readonly<Record<string, RootHandle>>, work: RootHandle) {
  const calls: { readonly name: RootName; readonly subfolder: string | undefined }[] = [];
  const received: RootHandle[] = [];
  const roots: Pick<RootsPort, 'root'> = {
    root: (name, scope) => {
      calls.push({ name, subfolder: scope?.subfolder });
      const handle = name === 'sessions' ? handles[scope?.subfolder ?? ''] : work;
      if (handle === undefined) throw new Error(`no handle for ${name} ${scope?.subfolder ?? ''}`);
      received.push(handle);
      return handle;
    },
  };
  return { roots, calls, received };
}

async function files(
  roots: Pick<RootsPort, 'root'>,
  warnings: string[] = [],
  fleet: readonly RegisteredAncestor[] = [],
  seed?: SessionFilesDeps['seed'],
) {
  const { storage, folder } = await memoryStorage({ clock: { now: () => NOW } });
  const subject = new SessionFiles({
    roots,
    storage,
    clock: { now: () => NOW },
    sleep: async () => undefined,
    fleet: () => fleet,
    ...(seed === undefined ? {} : { seed }),
    log: { warn: message => void warnings.push(message) },
  });
  return { subject, storage, folder };
}

async function wired() {
  const parent = await temporary();
  const first = await diskSessionsRoot(parent, FERRET);
  const second = await diskSessionsRoot(`${parent}/two`, OTHER);
  const work = await diskRoot(`${parent}/work`);
  const kernel = recordingKernel({ [FERRET]: first.root, [OTHER]: second.root }, work.root);
  return { ...kernel, first, work, parent };
}

describe('GAP(composition) the environment store, task store and effect ledger are built only on an internal root', () => {
  test('GAP(composition) 1-2: every roots.root call is the sessions root scoped to one ferret, and every handle a store gets is internal', async () => {
    // Arrange
    const kernel = await wired();
    const { subject } = await files(kernel.roots);

    // Act: build everything the Ferrets half builds on a ferret's root, for two ferrets
    for (const id of [FERRET, OTHER]) {
      subject.environmentStore(id);
      subject.taskStore(id);
      subject.effectLedger(id);
      await subject.environment.read(id).catch(() => undefined);
      await subject.port.prepare(ferretId(id));
    }

    // Assert
    expect(kernel.calls.length).toBeGreaterThan(0);
    expect(kernel.calls.every(call => call.name === 'sessions')).toBe(true);
    expect(new Set(kernel.calls.map(call => call.subfolder))).toEqual(new Set([FERRET, OTHER]));
    expect(kernel.received.every(handle => handle.internal === true && handle.name === 'sessions')).toBe(true);
  });

  test('BG-036 removeEnvironment deletes an ended ferret’s file, and leaves a ferret that was resumed first (it has a new credential)', async () => {
    // Arrange: a ferret holding an environment file.
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    await subject.environmentStore(FERRET).write(FERRET, { A: 'fixture' });

    // Act: the one still ended is removed; asked again while the registry no longer says ended, it stays.
    await subject.removeEnvironment(FERRET, () => true);
    const keptEnded = await subject.environmentStore(FERRET).read(FERRET);
    await subject.environmentStore(FERRET).write(FERRET, { A: 'new-credential-fixture' });
    await subject.removeEnvironment(FERRET, () => false);

    // Assert
    expect(keptEnded).toEqual({});
    expect(await subject.environmentStore(FERRET).read(FERRET)).toEqual({ A: 'new-credential-fixture' });
  });

  test('M6b removeEnvironment waits on the ferret’s serial queue: a start that is still writing its new environment is not undone', async () => {
    // Arrange: a start holds the ferret's queue. It writes the new credential, then (still inside the queue) the
    // registry flips to running, but only once the gate opens.
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    let ended = true;
    let openGate: () => void = () => undefined;
    const gate = new Promise<void>(resolve => (openGate = resolve));
    let written: () => void = () => undefined;
    const wroteNew = new Promise<void>(resolve => (written = resolve));
    const starting = subject.serial.run(FERRET, async () => {
      await subject.environmentStore(FERRET).write(FERRET, { A: 'new-credential-fixture' });
      written();
      await gate;
      ended = false;
    });
    await wroteNew;

    // Act: the end path asks to remove the file while the start is still in the queue, then the start finishes.
    const removing = subject.removeEnvironment(FERRET, () => ended);
    await new Promise(resolve => setTimeout(resolve, 20));
    const whileGated = await subject.environmentStore(FERRET).read(FERRET);
    openGate();
    await Promise.all([starting, removing]);

    // Assert: the remove ran after the start, saw the ferret running, and left the new credential alone.
    expect(whileGated).toEqual({ A: 'new-credential-fixture' });
    expect(await subject.environmentStore(FERRET).read(FERRET)).toEqual({ A: 'new-credential-fixture' });
  });

  test('GAP(composition) 3: a work handle passed to any of the three constructors throws at construction', async () => {
    // Arrange
    const { work } = await wired();

    // Act + Assert
    expect(() => new FileSessionEnvironmentStore(work.root, FERRET)).toThrow(
      /internal sessions root only \(got work\)/u,
    );
    expect(() => new FileSessionTaskStore(work.root, FERRET)).toThrow(/internal sessions root only \(got work\)/u);
    expect(() => new FileSessionEffectLedger(work.root, FERRET)).toThrow(/internal sessions root only \(got work\)/u);
  });

  test('GAP(composition) 3: a handle that says it is not internal is refused even when it is named sessions', async () => {
    // Arrange
    const { first } = await wired();
    const lying: RootHandle = { ...first.root, internal: false };

    // Act + Assert
    expect(() => new FileSessionEnvironmentStore(lying, FERRET)).toThrow(/internal sessions root only/u);
    expect(() => new FileSessionTaskStore(lying, FERRET)).toThrow(/internal sessions root only/u);
    expect(() => new FileSessionEffectLedger(lying, FERRET)).toThrow(/internal sessions root only/u);
  });

  test('GAP(composition) a store built for one ferret refuses a call that names another, rather than writing into this folder', async () => {
    // Arrange
    const { first } = await wired();

    // Act + Assert
    expect(() => new FileSessionEnvironmentStore(first.root, FERRET).file(OTHER)).toThrow(/through the folder of/u);
    expect(() => new FileSessionTaskStore(first.root, FERRET).file(OTHER)).toThrow(/through the folder of/u);
    expect(() =>
      new FileSessionEffectLedger(first.root, FERRET).file({ sessionId: OTHER, effectId: 'turn-1' }),
    ).toThrow(/through the folder of/u);
  });

  test('GAP(composition) 4: the handle the stores get is the kernel sessions root scoped to the ferret folder', async () => {
    // The kernel half (base, no fence, leftover adoption on sessions and not on work) is pinned in
    // `packages/core/kernel/tests/unit/host/sessions-root.test.ts` ("K1 the base is …", "K1 a record with its own
    // leftover temp link is readable …", "K1 the same leftover on a work root stays refused …").
    // Arrange
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    await subject.port.prepare(ferretId(FERRET));

    // Act
    const handle = subject.root(FERRET);
    const environment = handle.resolve('environment.json');

    // Assert: the kernel's own sessions handle for this ferret, resolving inside the ferret's folder
    expect(handle).toBe(kernel.first.root);
    expect(handle.name).toBe('sessions');
    expect(handle.internal).toBe(true);
    expect(environment.ok ? environment.value : environment.error).toEndWith(
      `/state/ferrets/sessions/${FERRET}/environment.json`,
    );
  });
});

describe('the ferret folder and the environment: what the store never does', () => {
  test('use, never read: the store hands a launch its environment and exposes nothing else about it', async () => {
    // Arrange
    const kernel = await wired();
    const { subject } = await files(kernel.roots);

    // Act
    await subject.environment.write(FERRET, { FY_SESSION_BOARD_CAPABILITY: 'fixture-value' });

    // Assert: the composition offers read and write by id for the launch and the rotation, and no listing or export
    expect(Object.keys(subject.environment).sort()).toEqual(['read', 'write']);
    expect(await subject.environment.read(FERRET)).toEqual({ FY_SESSION_BOARD_CAPABILITY: 'fixture-value' });
  });

  test('a damaged environment document is refused without quoting any of it', async () => {
    // Arrange
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    await subject.environment.write(FERRET, { A: 'b' });
    const target = kernel.first.root.resolve('environment.json');
    if (!target.ok) throw new Error(target.error);
    await kernel.first.root.publish(target.value, new TextEncoder().encode('{"FIXTURE_SECRET": 7'), { mode: 0o600 });

    // Act
    const failure = await subject.environment.read(FERRET).then(
      () => undefined,
      (error: unknown) => error as Error,
    );

    // Assert
    expect(failure?.message).toContain('is not a valid environment document');
    expect(failure?.message).not.toContain('FIXTURE_SECRET');
  });
});

describe('unbuilt adapters: provenance', () => {
  async function started(label?: string) {
    const kernel = await wired();
    const warnings: string[] = [];
    const { subject, storage } = await files(kernel.roots, warnings);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, label === undefined ? {} : { label }));
    return { subject, storage, warnings };
  }
  const provenanceOf = async (storage: Awaited<ReturnType<typeof files>>['storage'], id = FERRET) => {
    const parsed = SessionConfigSchema.parse(await storage.readConfig(id));
    return { provenance: parsed.provenance, label: parsed.label };
  };

  test('unbuilt adapters: a start stamps provenance and a resume carries the stamp forward, the stored document winning', async () => {
    // Arrange
    const { subject, storage } = await started();

    // Act: a start with a person behind it, then a resume
    await subject.port.stamp({ id: FERRET, requestedByHuman: true });
    const atStart = await provenanceOf(storage);
    await subject.port.carry(ferretId(FERRET));
    const afterResume = await provenanceOf(storage);

    // Assert: stamped at the start; the resume left every spawn fact exactly as the stored stamp had it
    expect(atStart.provenance).toMatchObject({ v: 1, at: NOW, origin: 'human', wardenLineage: false });
    expect(afterResume.provenance).toEqual(atStart.provenance);
    expect(afterResume.provenance?.parent).toBeUndefined();
  });

  test('unbuilt adapters: a retried start over a stamped document never rewrites the stamp', async () => {
    // Arrange
    const { subject, storage } = await started();
    await subject.port.stamp({ id: FERRET, requestedByHuman: true });
    const first = await provenanceOf(storage);

    // Act
    await subject.port.stamp({ id: FERRET, parent: 'p', requestedByHuman: false });

    // Assert
    expect((await provenanceOf(storage)).provenance).toEqual(first.provenance);
  });

  test('unbuilt adapters: a resume carries the label the document holds, so the group the session belongs to is not dropped', async () => {
    // Arrange
    const { subject, storage } = await started('team');
    await subject.port.stamp({ id: FERRET, label: 'team', requestedByHuman: true });

    // Act: the resume is handed the id and nothing else; the label is the document's
    await subject.port.carry(ferretId(FERRET));

    // Assert
    expect((await provenanceOf(storage)).label).toBe('team');
  });

  test('unbuilt adapters: a start with no session document records nothing, refuses nothing and says so', async () => {
    // Arrange
    const kernel = await wired();
    const warnings: string[] = [];
    const { subject, storage } = await files(kernel.roots, warnings);

    // Act
    await subject.port.stamp({ id: FERRET, requestedByHuman: true });
    await subject.port.carry(ferretId(FERRET));

    // Assert: no document was invented for it
    expect(await storage.readConfig(FERRET)).toBeUndefined();
    expect(warnings).toEqual(['a ferret has no session document yet, so its spawn stamp was not recorded']);
  });

  /**
   * The child (FERRET) has a document naming its parent (OTHER), which is what a resume restamps from; the parent is
   * registered under a NON-warden requested label.
   */
  async function underParent(parentDocument: 'damaged' | 'unreadable' | 'missing' | Record<string, unknown>) {
    const kernel = await wired();
    const { subject, storage, folder } = await files(kernel.roots, [], [{ id: OTHER, label: 'team' }]);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, { parent: OTHER }));
    if (parentDocument === 'unreadable') folder.plant(FerretConfigFile, '{"format": 1, "label": "fleet-', OTHER);
    // Valid JSON the session schema refuses: the stamp the parent carried is no longer a stamp.
    else if (parentDocument === 'damaged')
      folder.plant(
        FerretConfigFile,
        JSON.stringify({ format: 1, ...sessionConfig(OTHER, { label: WARDEN_LABEL }), provenance: { v: 99 } }),
        OTHER,
      );
    else if (parentDocument !== 'missing') await storage.writeConfig(OTHER, sessionConfig(OTHER, parentDocument));
    return { subject, storage };
  }
  const childOf = { id: FERRET, parent: OTHER, requestedByHuman: false } as const;

  test('unbuilt adapters: a damaged ancestor document refuses the start stamp (the start is refused)', async () => {
    for (const damage of ['damaged', 'unreadable'] as const) {
      // Arrange
      const { subject, storage } = await underParent(damage);

      // Act
      const refused = await subject.port.stamp(childOf).then(
        () => false,
        () => true,
      );

      // Assert: refused, and the child was not stamped `wardenLineage: false` behind the parent's back
      expect(refused).toBe(true);
      expect((await provenanceOf(storage)).provenance).toBeUndefined();
    }
  });

  test('unbuilt adapters: a resume over a damaged ancestor leaves the stored stamp untouched', async () => {
    for (const damage of ['damaged', 'unreadable'] as const) {
      // Arrange: a child whose document carries no stamp yet, which a resume would otherwise write
      const { subject, storage } = await underParent(damage);
      const before = await storage.readConfig(FERRET);

      // Act
      const refused = await subject.port.carry(ferretId(FERRET)).then(
        () => false,
        () => true,
      );

      // Assert: the recorder raised before it wrote, so the document is exactly as it was
      expect(refused).toBe(true);
      expect(await storage.readConfig(FERRET)).toEqual(before);
    }
  });

  test('unbuilt adapters: an ancestor label is the one its document holds, so the forced warden label shields the child', async () => {
    // Arrange: the registry still says `team` (what was asked); the document says `fleet-warden` (what was forced)
    const { subject, storage } = await underParent({ label: WARDEN_LABEL });

    // Act
    await subject.port.stamp(childOf);

    // Assert: the warden shield holds
    const stamped = await provenanceOf(storage);
    expect(stamped.provenance).toMatchObject({ origin: 'warden', wardenLineage: true, warden: OTHER });
    expect(stamped.label).toBe(WARDEN_LABEL);
  });

  test('unbuilt adapters: an ancestor stamp in its document shields the child, and a resume keeps it', async () => {
    // Arrange: the parent was stamped warden-descended; its own label has since drifted to `team`
    const wardenStamp = {
      v: 1,
      at: NOW,
      origin: 'warden',
      warden: 'mw7bp88g-aaaa0002',
      wardenLineage: true,
      lineageSource: 'self_label',
    };
    const { subject, storage } = await underParent({ label: 'team', provenance: wardenStamp });

    // Act
    await subject.port.carry(ferretId(FERRET));

    // Assert
    expect((await provenanceOf(storage)).provenance).toMatchObject({
      wardenLineage: true,
      lineageSource: 'parent_stamp',
    });
  });

  test('unbuilt adapters: a registered ancestor with no session document carries no stamp, and the start goes on', async () => {
    // Arrange: no parent document; the registry's requested label is all there is
    const plain = await underParent('missing');
    const kernel = await wired();
    const warden = await files(kernel.roots, [], [{ id: OTHER, label: WARDEN_LABEL }]);
    await warden.storage.writeConfig(FERRET, sessionConfig(FERRET));

    // Act
    await plain.subject.port.stamp(childOf);
    await warden.subject.port.stamp(childOf);

    // Assert: stamped, never refused; the registry's label is what decides, for lack of a document
    expect((await provenanceOf(plain.storage)).provenance).toMatchObject({ wardenLineage: false });
    expect((await provenanceOf(warden.storage)).provenance).toMatchObject({ wardenLineage: true, warden: OTHER });
  });

  /**
   * Ferrets' own service over the real session files, so a resume is driven by exactly the request it builds in the
   * daemon. The registry knows the child (FERRET) as it was ASKED to be: label `team`, no parent. Its session document
   * may say otherwise; the parent (OTHER) is not registered, only indexed through its document.
   */
  async function resumedByTheService(childDocument: Record<string, unknown>, parentDocument: Record<string, unknown>) {
    const kernel = await wired();
    const { storage } = await memoryStorage({ clock: { now: () => NOW } });
    const child: FerretRecord = {
      format: 1,
      id: ferretId(FERRET),
      name: 'child',
      role: 'lead',
      harness: 'claude-code',
      runner: 'tmux',
      folder: '/work',
      state: 'stopped',
      createdAt: T0,
      stateAt: T0,
    };
    const registry = new FerretRegistry([child]);
    registry.putDetails(child.id, { options: { label: 'team' } });
    const subject = new SessionFiles({
      roots: kernel.roots,
      storage,
      clock: { now: () => NOW },
      sleep: async () => undefined,
      // The daemon's own wiring (daemon/index.ts): the registry's requested label and its parent link.
      fleet: () =>
        registry.list().map(ferret => {
          const label = registry.detailsOf(ferret.id)?.options?.label;
          return {
            id: ferret.id,
            ...(label === undefined ? {} : { label }),
            ...(ferret.parent === undefined ? {} : { parent: ferret.parent }),
          };
        }),
      log: { warn: () => undefined },
    });
    await storage.writeConfig(OTHER, sessionConfig(OTHER, parentDocument));
    await storage.writeConfig(FERRET, sessionConfig(FERRET, childDocument));
    // A session's state document is written with its config (a revive counts its turn there, before the relaunch).
    await storage.upsertState(FERRET, () => ({ id: FERRET, status: 'stopped', turn: 0 }));
    const harness = new FakeHarness();
    const runner = new FakeRunner();
    const service = new FerretsService(registry, new FerretTokenDirectory(), {
      now: () => T0,
      newId: () => ferretId('never-minted'),
      newName: () => 'never-named',
      save: async () => {},
      saveTokens: async () => {},
      harness: () => harness,
      harnessKeys: () => [harness.key],
      runner: () => runner,
      decide: async () => ({ allow: true }),
      launchParts: () => [],
      sitrepSources: () => [],
      instructions: () => [],
      folder: path => ok(fenced(path)),
      changed: () => {},
      vault: { childEnvironment: async () => ok(emptyChildEnvironment()) },
      asks: NO_ASKS,
      session: subject.port,
    });
    return { resumed: await service.resume(child.id, undefined, { origin: PERSON_ORIGIN }), storage };
  }

  test('unbuilt adapters: a resume takes label and parent from the session document, so a warden parent the registry does not name still shields the child', async () => {
    // Arrange: the document names a warden parent and an owner's label; the registry names neither
    const { resumed, storage } = await resumedByTheService(
      { parent: OTHER, label: 'edited-by-owner' },
      { label: WARDEN_LABEL },
    );

    // Assert: today's recorder restamps from the document, so the child is warden offspring for good
    expect(resumed.ok).toBe(true);
    const stamped = await provenanceOf(storage);
    expect(stamped.provenance).toMatchObject({ origin: 'warden', wardenLineage: true, warden: OTHER, parent: OTHER });
    // The label is the one the warden stamp forces (today's), and never the registry's `team`.
    expect(stamped.label).toBe(WARDEN_LABEL);
  });

  test('unbuilt adapters: a resume keeps the label the owner gave the session document, not the label the registry was asked for', async () => {
    // Arrange: an ordinary parent, an owner's edited label, and a registry that still says `team` with no parent
    const { resumed, storage } = await resumedByTheService(
      { parent: OTHER, label: 'edited-by-owner' },
      { label: 'crew' },
    );

    // Assert
    expect(resumed.ok).toBe(true);
    const stamped = await provenanceOf(storage);
    expect(stamped.label).toBe('edited-by-owner');
    expect(stamped.provenance).toMatchObject({ origin: 'session', wardenLineage: false, parent: OTHER });
  });

  test("unbuilt adapters: a resume over the session's own damaged document writes nothing and quotes none of it", async () => {
    // Arrange: valid JSON the session schema refuses (today's `sessions.get` throws on it)
    const kernel = await wired();
    const { subject, folder } = await files(kernel.roots);
    const damaged = JSON.stringify({
      format: 1,
      ...sessionConfig(FERRET, { label: 'FIXTURE_SECRET' }),
      provenance: { v: 99 },
    });
    folder.plant(FerretConfigFile, damaged, FERRET);

    // Act
    const failure = await subject.port.carry(ferretId(FERRET)).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );

    // Assert: refused, named by id only, and the document is byte-for-byte as it was
    expect(failure?.message).toContain(FERRET);
    expect(failure?.message).not.toContain('FIXTURE_SECRET');
    expect(folder.raw(FerretConfigFile, FERRET)).toBe(damaged);
  });

  /**
   * In 5.0 every ferret Ferrets' own service has stopped or resumed holds ONLY history.jsonl (daemon/index.ts
   * `appendHistory` writes it; nothing writes config.json), and DaemonStorage indexes a folder holding only a journal on
   * any sweep, replay or append. That one unproven session is SKIPPED and said once in the log (2026-11-24: it used to
   * refuse EVERY stamp fleet-wide); only a walk that reaches it is refused, and a start with no parent never does.
   */
  test('an indexed session with no config.json is skipped and logged once: a documented start and its resume still go on', async () => {
    // Arrange: OTHER is a registered service ferret whose folder holds only a journal, written as appendHistory does
    const kernel = await wired();
    const warnings: string[] = [];
    const { subject, storage, folder } = await files(kernel.roots, warnings, [{ id: OTHER, label: 'team' }]);
    await folder
      .port([FerretHistoryFiles])
      .append(FerretHistoryFiles, encodeSessionEvent(createSessionEvent(OTHER, 0, NOW, 'ferret.stopped', {})), OTHER);
    await storage.rebuildIndex();
    expect(storage.listSessions().map(session => session.id)).toContain(OTHER);
    expect(await storage.readConfig(OTHER)).toBeUndefined();
    await storage.writeConfig(FERRET, sessionConfig(FERRET));
    const before = await storage.readConfig(FERRET);

    // Act
    const start = await subject.port.stamp({ id: FERRET, requestedByHuman: true }).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );
    const resume = await subject.port.carry(ferretId(FERRET)).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    // Assert: neither is refused, and the skipped session is said once, by id, however many snapshots were taken
    expect(start).toBeUndefined();
    expect(resume).toBeUndefined();
    expect(await storage.readConfig(FERRET)).toBeDefined();
    expect(before).toBeDefined();
    expect(warnings.filter(line => line.includes(`indexed session ${OTHER} disappeared`))).toHaveLength(1);
  });

  /**
   * GAP(provenance), pinned. Today's start always takes the spawn ancestry snapshot, so a damaged, unreadable or
   * vanished ancestor refuses EVERY start. The session-document writer (ruling #31b) now makes a document for every
   * ferret the registry holds before its stamp, so the daemon's starts take that snapshot as today's do
   * (`deliver-turns.test.ts`). This pins the one branch left: a start for a ferret the registry holds NO record of
   * (this fixture binds no `seed`) has no document to make, returns before the snapshot and records nothing; the same
   * ancestry DOES refuse once the child has a document.
   */
  test('GAP(provenance) a start the registry holds no record for has no document to make, so it records nothing and its ancestry is never checked; once it has a document the same ancestry refuses', async () => {
    for (const damage of ['damaged', 'unreadable', 'vanished'] as const) {
      // Arrange: the child (FERRET) has no document; its registered parent (OTHER) is damaged, or indexed with none
      const kernel = await wired();
      const warnings: string[] = [];
      const { subject, storage, folder } = await files(kernel.roots, warnings, [{ id: OTHER, label: 'team' }]);
      if (damage === 'unreadable') folder.plant(FerretConfigFile, '{"format": 1, "label": "fleet-', OTHER);
      else if (damage === 'damaged')
        folder.plant(
          FerretConfigFile,
          JSON.stringify({ format: 1, ...sessionConfig(OTHER, { label: WARDEN_LABEL }), provenance: { v: 99 } }),
          OTHER,
        );
      else {
        await folder
          .port([FerretHistoryFiles])
          .append(
            FerretHistoryFiles,
            encodeSessionEvent(createSessionEvent(OTHER, 0, NOW, 'ferret.stopped', {})),
            OTHER,
          );
        await storage.rebuildIndex();
      }

      // Act
      const start = await subject.port.stamp({ id: FERRET, parent: OTHER, requestedByHuman: false }).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );

      // Assert: not refused, nothing written for the child, and the log line is the only trace
      expect(start).toBeUndefined();
      expect(await storage.readConfig(FERRET)).toBeUndefined();
      expect(warnings).toEqual(['a ferret has no session document yet, so its spawn stamp was not recorded']);

      // Contrast: the same ancestry refuses the start as soon as the child has a document (the snapshot is taken).
      // The document is the child's own, written as it lands on disk (a write naming a damaged parent is refused).
      folder.plant(
        FerretConfigFile,
        JSON.stringify({ format: 1, ...sessionConfig(FERRET, { parent: OTHER }) }),
        FERRET,
      );
      const documented = await subject.port.stamp({ id: FERRET, parent: OTHER, requestedByHuman: false }).then(
        () => undefined,
        (error: unknown) => (error instanceof Error ? error.message : String(error)),
      );
      // refused for the ANCESTOR, quoting none of its bytes
      expect(documented).toContain(OTHER);
      expect(documented).not.toContain('fleet-');
    }
  });
});

describe('ci-lane-s F1 (row 55) a start the port admitted as outside the Warden’s tree is refused by the stamp when lineage resolves true', () => {
  async function under(parentDocument: Record<string, unknown>) {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots, [], [{ id: OTHER, label: 'team' }]);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, { parent: OTHER }));
    await storage.writeConfig(OTHER, sessionConfig(OTHER, parentDocument));
    return { subject, storage };
  }
  const provenanceOf = async (storage: Awaited<ReturnType<typeof files>>['storage']) =>
    SessionConfigSchema.parse(await storage.readConfig(FERRET)).provenance;
  const admitted = { id: FERRET, parent: OTHER, requestedByHuman: false, notInWardenTree: true } as const;

  test('a parent whose document marks it in the Warden’s tree refuses the admitted start, and nothing is stamped', async () => {
    const { subject, storage } = await under({ label: WARDEN_LABEL });

    const refused = await subject.port.stamp(admitted).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error.message : String(error)),
    );

    expect(refused).toBe('a start the port admitted as outside the Warden’s tree would be stamped into it');
    expect(await provenanceOf(storage)).toBeUndefined();
  });

  test('the same start without the admission is stamped into the Warden’s lineage, as the route’s start is', async () => {
    const { subject, storage } = await under({ label: WARDEN_LABEL });

    await subject.port.stamp({ id: FERRET, parent: OTHER, requestedByHuman: false });

    expect(await provenanceOf(storage)).toMatchObject({ origin: 'warden', wardenLineage: true });
  });

  test('an admitted start under an ordinary parent is stamped as before', async () => {
    const { subject, storage } = await under({ label: 'team' });

    await subject.port.stamp(admitted);

    expect(await provenanceOf(storage)).toMatchObject({ origin: 'session', wardenLineage: false, parent: OTHER });
  });
});

describe('ci-lane-s-r2 N1 (row 58) the lineage question waits for the document backfill, as the start’s stamp does', () => {
  test('in the boot window an indexed parent with no document yet is answered after the backfill, not refused', async () => {
    // Arrange: the parent has only a history file (indexed, no document); the registry can seed one for it
    const kernel = await wired();
    const { subject, storage, folder } = await files(kernel.roots, [], [{ id: OTHER, label: 'team' }], id => ({
      record: {
        format: 1,
        id: ferretId(id),
        name: 'parent',
        role: 'lead',
        harness: 'claude-code',
        runner: 'tmux',
        folder: '/work',
        state: 'stopped',
        createdAt: T0,
        stateAt: T0,
      },
      details: undefined,
    }));
    await folder
      .port([FerretHistoryFiles])
      .append(FerretHistoryFiles, encodeSessionEvent(createSessionEvent(OTHER, 0, NOW, 'ferret.stopped', {})), OTHER);
    await storage.rebuildIndex();
    let release: (ferrets: readonly string[]) => void = () => undefined;
    const backfilling = subject.backfill(
      () =>
        new Promise<readonly string[]>(resolve => {
          release = resolve;
        }),
    );

    // Act: asked while the backfill is still running, then the backfill finishes
    const asked = subject.port.inWardenLineage!(ferretId(OTHER));
    release([OTHER]);
    await backfilling;

    // Assert: answered (not in the tree), where an unawaited snapshot would have thrown for the missing document
    expect(await asked).toBe(false);
  });
});

describe('the ferret folder is held private when a ferret starts', () => {
  test('F-0303 prepare makes the per-ferret folder 0700 and narrows an existing wider one', async () => {
    // Arrange
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    await mkdir(kernel.first.folder, { mode: 0o755, recursive: true });
    await chmod(kernel.first.folder, 0o755);

    // Act
    await subject.port.prepare(ferretId(FERRET));

    // Assert
    expect((await lstat(kernel.first.folder)).mode & 0o777).toBe(0o700);
  });
});

describe('c58-16 the ferret’s own compact-at is one field of its session config', () => {
  async function documented() {
    const kernel = await wired();
    const { subject, storage, folder } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, { label: 'team', agenda: true }));
    return { subject, storage, folder };
  }
  const configOf = async (storage: Awaited<ReturnType<typeof files>>['storage']) =>
    (await storage.readConfig(FERRET)) as Record<string, unknown>;

  test('a set records the value and a clear drops only it: every other field survives both, and the launch read sees each', async () => {
    const { subject, storage } = await documented();
    const before = await configOf(storage);

    await subject.port.setCompactAt?.(ferretId(FERRET), 250_000);
    const set = await configOf(storage);
    expect(set).toEqual({ ...before, compactAt: 250_000 });
    expect(await subject.port.compactAt?.(ferretId(FERRET))).toBe(250_000);

    await subject.port.setCompactAt?.(ferretId(FERRET), 'auto');
    expect((await configOf(storage)).compactAt).toBe('auto');

    await subject.port.setCompactAt?.(ferretId(FERRET), undefined);
    const cleared = await configOf(storage);
    expect(cleared).toEqual(before);
    expect('compactAt' in cleared).toBe(false);
    expect(cleared).toMatchObject({ label: 'team', agenda: true });
    expect(await subject.port.compactAt?.(ferretId(FERRET))).toBeUndefined();
  });

  test('U0c launchFast: the launched answer, until the harness reports a newer one (a live /fast), and nothing when never decided', async () => {
    const { subject, storage } = await documented();
    const read = async () => await subject.port.launchFast?.(ferretId(FERRET));
    await storage.writeState(FERRET, sessionState(FERRET));
    expect(await read()).toBeUndefined();

    await storage.writeConfig(FERRET, sessionConfig(FERRET, { launchFast: true }));
    expect(await read()).toBe(true);

    // A report from BEFORE the last decision is the old account's, and is ignored; one AFTER it is the owner's /fast.
    await storage.writeState(
      FERRET,
      sessionState(FERRET, { observedFast: false, observedModelAt: '2000-01-01T00:00:00.000Z' }),
    );
    expect(await read()).toBe(true);
    await storage.writeState(
      FERRET,
      sessionState(FERRET, { observedFast: false, observedModelAt: '2999-01-01T00:00:00.000Z' }),
    );
    expect(await read()).toBe(false);
  });

  test('launchEffort: the picked level, until the harness reports a newer one than the launch gave it; nothing when nobody picked', async () => {
    const { subject, storage } = await documented();
    const id = ferretId(FERRET);
    const read = async () => await subject.port.launchEffort?.(id);
    const reports = async (observedEffortAt: string) =>
      await storage.writeState(FERRET, sessionState(FERRET, { observedReasoningEffort: 'low', observedEffortAt }));
    await reports('2999-01-01T00:00:00.000Z');
    expect(await read()).toBeUndefined();

    // Picked, but no launch gave it yet (a ferret from before the level was put on the command line).
    await storage.writeConfig(FERRET, sessionConfig(FERRET, { launchReasoningEffort: 'high' }));
    expect(await read()).toBe('high');

    await subject.port.effortGiven?.(id, 'high', '2027-01-01T00:00:00.000Z' as never);
    expect(await configOf(storage)).toMatchObject({
      launchReasoningEffort: 'high',
      launchEffortAt: '2027-01-01T00:00:00.000Z',
    });
    expect(await read()).toBe('low');
    await reports('2000-01-01T00:00:00.000Z');
    expect(await read()).toBe('high');
  });

  test('launchEffort answers nothing for documents that cannot be read', async () => {
    const kernel = await wired();
    const { subject } = await files(kernel.roots);
    expect(await subject.port.launchEffort?.(ferretId(FERRET))).toBeUndefined();
  });

  test('a ferret with no session document is refused and none is made from nothing', async () => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);

    await expect(subject.port.setCompactAt?.(ferretId(FERRET), 200_000)).rejects.toBeDefined();

    expect(await storage.readConfig(FERRET).catch(() => undefined)).toBeUndefined();
  });

  test('a document that is not an object is refused, quoted nowhere, and left as it was', async () => {
    const kernel = await wired();
    const { subject, folder } = await files(kernel.roots);
    folder.plant(FerretConfigFile, '["FIXTURE_SECRET"]', FERRET);

    const failure = await subject.port.setCompactAt?.(ferretId(FERRET), 200_000).then(
      () => undefined,
      (error: unknown) => (error instanceof Error ? error : new Error(String(error))),
    );

    expect(failure).toBeDefined();
    expect(failure?.message).not.toContain('FIXTURE_SECRET');
    expect(folder.raw(FerretConfigFile, FERRET)).toBe('["FIXTURE_SECRET"]');
  });
});

describe('c58-28b a runtime rename re-points one ferret’s session config under the storage lock', () => {
  const rename = { from: 'work', to: 'play', fromWrapper: '/fleet/bin/work', toWrapper: '/fleet/bin/play' };
  async function documented(fields: Record<string, unknown>) {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, fields));
    return { subject, storage };
  }
  const configOf = async (storage: Awaited<ReturnType<typeof files>>['storage']) =>
    (await storage.readConfig(FERRET)) as Record<string, unknown>;

  test('the agent and the head of the argv move, and no other field is touched', async () => {
    const { subject, storage } = await documented({
      agent: 'work',
      command: ['/fleet/bin/work', '--resume', 'x'],
      label: 'team',
      agenda: true,
    });
    const before = await configOf(storage);

    expect(await subject.port.repointRuntime?.(ferretId(FERRET), rename)).toBe(true);

    expect(await configOf(storage)).toEqual({
      ...before,
      agent: 'play',
      command: ['/fleet/bin/play', '--resume', 'x'],
    });
  });

  test('a config on another runtime is not written at all, and says it did not move', async () => {
    const { subject, storage } = await documented({ agent: 'other', command: ['/fleet/bin/other'] });
    const before = await configOf(storage);

    expect(await subject.port.repointRuntime?.(ferretId(FERRET), rename)).toBe(false);

    expect(await configOf(storage)).toEqual(before);
  });

  test('a write racing the re-point is not lost: both land, in either order', async () => {
    const { subject, storage } = await documented({ agent: 'work', command: ['/fleet/bin/work'] });

    await Promise.all([
      subject.port.repointRuntime?.(ferretId(FERRET), rename),
      subject.port.setCompactAt?.(ferretId(FERRET), 250_000),
    ]);

    expect(await configOf(storage)).toMatchObject({ agent: 'play', command: ['/fleet/bin/play'], compactAt: 250_000 });
  });

  test('a ferret with no session document has no facts and does not move, and none is made from nothing', async () => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);

    expect(await subject.port.runtimeFacts?.(ferretId(FERRET))).toBeUndefined();
    expect(await subject.port.repointRuntime?.(ferretId(FERRET), rename)).toBe(false);

    expect(await storage.readConfig(FERRET).catch(() => undefined)).toBeUndefined();
  });

  test('the runtime facts read the agent and the wrapper', async () => {
    const { subject } = await documented({ agent: 'work', command: ['/fleet/bin/work', '-x'] });
    expect(await subject.port.runtimeFacts?.(ferretId(FERRET))).toEqual({
      agent: 'work',
      executable: '/fleet/bin/work',
    });
  });
});

test.each([new Error('runner refused'), 'runner refused'])(
  'a failed stop durably fences runtime input, preserves terminal evidence, and only a confirmed stop clears it (%s)',
  async failure => {
    const world = await liveSession();
    try {
      await world.start();
      const id = parseSessionId(world.id);
      await world.storage.updateState(id, current => ({
        ...(current as Record<string, unknown>),
        finishedAt: NOW,
        exitCode: 137,
      }));
      const stop = world.runner.stop.bind(world.runner);
      world.runner.stop = async () => {
        throw failure;
      };
      await expect(world.service.stop(world.id, 'now', 'operator stop')).rejects.toBe(failure);
      expect(world.registry.get(world.id)?.state).toBe('working');
      expect(await world.storage.readState(id)).toMatchObject({
        status: 'kill_failed',
        reason: 'operator stop: runner refused',
        finishedAt: NOW,
        exitCode: 137,
      });
      world.runner.stop = stop;
      await world.service.stop(world.id, 'now', 'confirmed stop');
      expect(await world.storage.readState(id)).toMatchObject({
        status: 'stopped',
        reason: 'confirmed stop',
        exitCode: 137,
      });
      expect(world.registry.get(world.id)?.state).toBe('stopped');
    } finally {
      await world.close();
    }
  },
);

test.each(['gone', 'dead'] as const)(
  'a watcher that proves the pane %s settles the ferret but keeps a failed stop fenced until a stop runs again',
  async observed => {
    const world = await liveSession();
    try {
      await world.start();
      const id = parseSessionId(world.id);
      world.ports.stopUnconfirmed = async () => stopUnconfirmedIn(await world.storage.readState(id));
      const handle = world.registry.get(world.id)?.handle as RunnerHandle | undefined;
      if (handle === undefined) throw new Error('the started ferret has no handle');
      const stop = world.runner.stop.bind(world.runner);
      let stops = 0;
      world.runner.stop = async () => {
        stops += 1;
        throw new Error('runner refused');
      };
      await expect(world.service.stop(world.id, 'now')).rejects.toThrow('runner refused');
      const settle = async (confirmed: boolean) =>
        observed === 'gone'
          ? await world.service.settleGone(
              world.id,
              handle,
              { from: 'watcher', reason: 'terminal gone' },
              async () => confirmed && (await world.runner.gone(world.id)),
            )
          : await world.service.settleExited(
              world.id,
              handle,
              { status: 1 },
              'watcher',
              async () => confirmed && (await world.runner.exited(world.id, handle)) !== undefined,
            );
      expect(await settle(false)).toBe(false);
      expect(await world.storage.readState(id)).toMatchObject({ status: 'kill_failed' });

      if (observed === 'gone') await stop(handle, 'now', world.id);
      else world.runner.die(handle, { status: 1 });
      expect(await settle(true)).toBe(true);
      expect(world.registry.get(world.id)?.state).toBe('stopped');
      // A vanished pane proves nothing about the processes it owned: the fence stays and a resume is still refused.
      expect(await world.storage.readState(id)).toMatchObject({ status: 'kill_failed' });
      expect(await world.service.resume(world.id, undefined, { origin: PERSON_ORIGIN })).toMatchObject({
        ok: false,
        error: { code: 'refused' },
      });
      expect(world.runner.starts).toBe(1);

      // A stop of the stopped ferret runs the cleanup again, pane gone or not, and only that lifts the fence.
      world.runner.stop = async (...args: Parameters<typeof stop>) => {
        stops += 1;
        return await stop(...args);
      };
      await world.service.stop(world.id, 'now');
      expect(stops).toBe(2);
      expect(await world.storage.readState(id)).toMatchObject({ status: 'stopped' });
      expect(await world.service.resume(world.id, undefined, { origin: PERSON_ORIGIN })).toMatchObject({ ok: true });
      expect(world.runner.starts).toBe(2);
    } finally {
      await world.close();
    }
  },
);

test('a stop whose confirmation cannot be written still settles the ferret', async () => {
  const world = await liveSession();
  try {
    await world.start();
    const port = world.files.port as {
      recordStop?: (ferret: string, outcome: string, reason: string) => Promise<void>;
    };
    port.recordStop = async (_ferret, outcome) => {
      if (outcome === 'confirmed') throw new Error('state unreadable');
    };
    await world.service.stop(world.id, 'now');
    expect(world.registry.get(world.id)?.state).toBe('stopped');
  } finally {
    await world.close();
  }
});

test('a fenced ferret with no pane to stop through keeps its fence and says why', async () => {
  const world = await liveSession();
  try {
    await world.start();
    const id = parseSessionId(world.id);
    world.ports.stopUnconfirmed = async () => stopUnconfirmedIn(await world.storage.readState(id));
    const handle = world.registry.get(world.id)?.handle as RunnerHandle | undefined;
    if (handle === undefined) throw new Error('the started ferret has no handle');
    // A fence from before the handle was kept with it, then a watcher that settled the pane it lost.
    await world.storage.updateState(id, current => ({ ...(current as object), status: 'kill_failed', reason: 'old' }));
    await world.runner.stop(handle, 'now', world.id);
    expect(
      await world.service.settleGone(world.id, handle, { from: 'watcher', reason: 'terminal gone' }, async () => true),
    ).toBe(true);
    await expect(world.service.stop(world.id, 'now')).rejects.toMatchObject({ status: 409, code: 'stop_unconfirmed' });
    expect(await world.storage.readState(id)).toMatchObject({ status: 'kill_failed' });
  } finally {
    await world.close();
  }
});

describe('a revive that has nothing to type writes no turn (the silent return of a finished turn)', () => {
  const turnFiles = async (folder: string): Promise<readonly string[]> =>
    await readdir(`${folder}/turns`).catch(() => []);

  const revived = async (request: { readonly message?: string; readonly mode: 'auto' | 'interactive' }) => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, {}));
    await storage.upsertState(FERRET, () => ({ id: FERRET, status: 'stopped', turn: 0 }));
    await subject.port.prepare(ferretId(FERRET));
    const turn = await subject.port.revive?.(ferretId(FERRET), request);
    return { turn, turns: await turnFiles(kernel.first.folder) };
  };

  test('an auto ferret resumed with NO message still gets the default turn (undefined is not the same as nothing)', async () => {
    const { turn, turns } = await revived({ mode: 'auto' });

    expect(turn).toBeDefined();
    expect(turns.length).toBeGreaterThan(0);
  });

  test('an auto ferret resumed with SAY_NOTHING comes back with no turn written and none typed', async () => {
    const { turn, turns } = await revived({ message: SAY_NOTHING, mode: 'auto' });

    expect(turn).toBeUndefined();
    expect(turns).toEqual([]);
  });

  test('an auto ferret resumed with a text still gets that text as its turn', async () => {
    const { turn } = await revived({
      message: 'Ferretry resumed you after the machine restarted mid-turn.',
      mode: 'auto',
    });

    expect(turn).toBeDefined();
  });

  test('an interactive ferret resumed with no message gets no turn, as before', async () => {
    const { turn } = await revived({ mode: 'interactive' });

    expect(turn).toBeUndefined();
  });
});

describe('the last state a ferret reported before it ended (the journal event session.exited)', () => {
  const NOTHING = undefined;

  type Written = { readonly type: string; readonly data: unknown; readonly viaIndex?: true };

  /** The events as the program writes them: the settle's end and a resume go through `appendHistory`, which does not touch the index. */
  const exitedWith = async (events: readonly Written[]) => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, {}));
    for (const event of events)
      if (event.viaIndex === true) await storage.append(FERRET, event.type, event.data);
      else await storage.appendHistory(FERRET, event.type, event.data);
    return await subject.port.exitedFrom?.(ferretId(FERRET));
  };

  const filler = (count: number): readonly Written[] =>
    Array.from({ length: count }, (_, index) => ({ type: 'session.note', data: { index }, viaIndex: true as const }));
  const exited = (from: string): Written => ({ type: 'session.exited', data: { from, status: 'failed' } });
  const resumed: Written = { type: 'session.resumed', data: { automatic: true } };

  test('is the status the latest session.exited said the ferret was in', async () => {
    expect(await exitedWith([exited('running'), exited('awaiting_user')])).toBe('awaiting_user');
    expect(await exitedWith([exited('awaiting_user'), exited('running')])).toBe('running');
  });

  test('is unknown when there is no session.exited, or it names no status', async () => {
    expect(await exitedWith([])).toBe(NOTHING);
    expect(await exitedWith([{ type: 'session.exited', data: { status: 'failed' } }])).toBe(NOTHING);
  });

  test('finds the exit written by appendHistory behind 300 indexed events (the index does not count it)', async () => {
    expect(await exitedWith([...filler(300), exited('awaiting_user')])).toBe('awaiting_user');
  });

  test("is unknown when the ferret was resumed after its exit: that exit is an older death's", async () => {
    expect(await exitedWith([exited('awaiting_user'), resumed])).toBe(NOTHING);
  });

  test('is unknown for a cut ferret whose own exit event is missing: the older exit at rest has a resume after it', async () => {
    expect(await exitedWith([exited('awaiting_user'), resumed, ...filler(3)])).toBe(NOTHING);
  });

  /** Whether a declared wait stood open at the last exit, with the journal written as the program writes it. */
  const waitedWith = async (events: readonly Written[]) => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, {}));
    for (const event of events)
      if (event.viaIndex === true) await storage.append(FERRET, event.type, event.data);
      else await storage.appendHistory(FERRET, event.type, event.data);
    return await subject.port.waitingAtEnd?.(ferretId(FERRET));
  };
  const waiting: Written = { type: 'session.waiting', data: { reason: 'a long test run' } };
  const cleared: Written = { type: 'session.waiting_cleared', data: {} };
  // the monitor's expiry: the record is cleared FIRST, and the wake sent after it may never have reached the pane
  const elapsed: Written = {
    type: 'session.waiting_cleared',
    data: { reason: 'declared wait elapsed (4 min)', by: WAIT_CLEARED_BY },
  };

  test('a declared wait with no clearing before the last exit is open at the end', async () => {
    expect(await waitedWith([waiting, exited('awaiting_user')])).toBe(true);
    expect(await waitedWith([waiting, ...filler(300), exited('awaiting_user')])).toBe(true);
  });

  test('a wait that was cleared, or none at all, is not open at the end', async () => {
    expect(await waitedWith([waiting, cleared, exited('awaiting_user')])).toBe(false);
    expect(await waitedWith([exited('awaiting_user')])).toBe(false);
  });

  test("a wait the CLOCK ended (the monitor's expiry) and no line after it from the ferret is still open: its wake may never have landed", async () => {
    expect(await waitedWith([waiting, elapsed, exited('awaiting_user')])).toBe(true);
    // brought back afterwards: its return line closes it
    expect(await waitedWith([waiting, elapsed, exited('awaiting_user'), resumed, exited('awaiting_user')])).toBe(false);
    // a wait cleared by anybody else, and an old line with no mark, closes it as it always did
    expect(
      await waitedWith([
        waiting,
        { type: 'session.waiting_cleared', data: { reason: 'signalled working' } },
        exited('awaiting_user'),
      ]),
    ).toBe(false);
  });

  test('a wait from before the ferret was brought back and ended again without a new wait is not open', async () => {
    expect(await waitedWith([waiting, exited('awaiting_user'), resumed, exited('awaiting_user')])).toBe(false);
    expect(await waitedWith([waiting, { type: 'session.stopped', data: {} }, resumed, exited('awaiting_user')])).toBe(
      false,
    );
  });

  /** Lines that decide nothing, each `kilobytes` KB wide: enough of them push everything before them out of a 64 KB window. */
  const bulky = (count: number, kilobytes = 1): readonly Written[] =>
    Array.from({ length: count }, (_, index) => ({
      type: 'session.note',
      data: { index, pad: 'x'.repeat(kilobytes * 1024) },
      viaIndex: true as const,
    }));

  test('a wait followed by more than a 64 KB window of other lines before the exit is still open (a larger read finds it)', async () => {
    expect(await waitedWith([waiting, ...bulky(100), exited('awaiting_user')])).toBe(true);
  });

  test('more than a 64 KB window of other lines since the last return, and no wait, is not open: still silent', async () => {
    expect(await waitedWith([waiting, exited('awaiting_user'), resumed, ...bulky(100), exited('awaiting_user')])).toBe(
      false,
    );
    // the beginning of the journal is in the larger read: nothing decides, nothing waited
    expect(await waitedWith([...bulky(100), exited('awaiting_user')])).toBe(false);
  });

  test("no deciding line even in the larger read, and not the journal's beginning, is not answered: the read throws, so the text is typed", async () => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, {}));
    await storage.appendHistory(FERRET, 'session.waiting', {});
    for (const event of bulky(40, 120)) await storage.append(FERRET, event.type, event.data);
    await storage.appendHistory(FERRET, 'session.exited', { from: 'awaiting_user', status: 'failed' });
    await expect(subject.port.waitingAtEnd?.(ferretId(FERRET))).rejects.toThrow('no line that decides');
  });

  test("says nothing when there is no exit, or a line after it shows the exit is an older death's", async () => {
    expect(await waitedWith([waiting])).toBe(NOTHING);
    expect(await waitedWith([waiting, exited('awaiting_user'), resumed])).toBe(NOTHING);
  });

  /** The time of the latest resume line, written as the program writes it (appendHistory, behind the index). */
  const resumedWith = async (events: readonly Written[]) => {
    const kernel = await wired();
    const { subject, storage } = await files(kernel.roots);
    await storage.writeConfig(FERRET, sessionConfig(FERRET, {}));
    for (const event of events)
      if (event.viaIndex === true) await storage.append(FERRET, event.type, event.data);
      else await storage.appendHistory(FERRET, event.type, event.data);
    return await subject.port.resumedAt?.(ferretId(FERRET));
  };

  test('the latest resume line has a time, also behind 300 indexed events', async () => {
    expect(await resumedWith([resumed])).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
    expect(await resumedWith([...filler(300), resumed, exited('awaiting_user')])).toMatch(/^\d{4}-\d{2}-\d{2}T/u);
  });

  test('has no resume time when the journal holds no resume line: a first start', async () => {
    expect(await resumedWith([])).toBe(NOTHING);
    expect(await resumedWith([exited('awaiting_user')])).toBe(NOTHING);
  });

  test("is unknown when the CLI was restarted after the exit: a restart line shows the exit is an older death's", async () => {
    expect(await exitedWith([exited('awaiting_user'), { type: 'session.restarted', data: {} }])).toBe(NOTHING);
  });

  test('is unknown after the owner stopped it: a stop is not a state it ended in', async () => {
    expect(await exitedWith([exited('awaiting_user'), { type: 'session.stopped', data: {} }])).toBe(NOTHING);
  });
});
