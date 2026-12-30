/**
 * Two settings saves, through the kernel's real config writer: a save sends only the keys that changed. The order is FORCED by a gate on the write of the first one
 * (no clock, no many tries): the first save has read the file and waits, the second save is made, then the first goes on.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { ConfigPort, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { wardenConfigPatchFrom } from '../../app/features/warden/warden-settings-model.ts';
import { effectiveWardenConfig, stopsJobsInWords, WARDEN_CONFIG, type WardenFile } from '../../contract/index.ts';
import { ConfigWardenConfigStore, WardenConfigMoved } from '../../daemon/adapters/config-store.ts';
import type { WardenConfigPatch } from '../../daemon/lib/index.ts';

const HOME = '/home/fy';
const SEED = '# the owner’s settings\nenabled: true\nguard:\n  threshold: 0.7\n  usdPerMillionInputTokens: 2\n';

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

async function world(judge = false) {
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-22T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'warden', def: WARDEN_CONFIG }],
    judge: () => judge,
  });
  await files.reload();
  const port = files.port('warden');
  should((await port.write(WARDEN_CONFIG, undefined, SEED)).kind).equal('written');
  return { port, disk: () => String(fs.snapshot().get(`${HOME}/config/warden.yaml`)) };
}

/** `port`, except that the first write made through it waits until `release()`; `reached` settles once it waits. */
function parkedFirstWrite(port: ConfigPort) {
  const gate = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  let parked = false;
  const park = async () => {
    if (parked) return;
    parked = true;
    reached.resolve(undefined);
    await gate.promise;
  };
  const gated = {
    ...port,
    write: async (...args: Parameters<ConfigPort['write']>) => (await park(), await port.write(...args)),
    writeAsCaller: async (...args: Parameters<ConfigPort['writeAsCaller']>) => (
      await park(), await port.writeAsCaller(...args)
    ),
    writeAsOwner: async (...args: Parameters<ConfigPort['writeAsOwner']>) => (
      await park(), await port.writeAsOwner(...args)
    ),
  } as ConfigPort;
  return { gated, reached: reached.promise, release: () => gate.resolve(undefined) };
}

/** `port`, except that the first etag asked of it is answered only after `release()`; `reached` settles once it is asked. */
function parkedFirstEtag(port: ConfigPort) {
  const gate = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  let parked = false;
  const gated = {
    ...port,
    etag: async (...args: Parameters<ConfigPort['etag']>) => {
      if (!parked) {
        parked = true;
        reached.resolve(undefined);
        await gate.promise;
      }
      return await port.etag(...args);
    },
  } as ConfigPort;
  return { gated, reached: reached.promise, release: () => gate.resolve(undefined) };
}

describe('two settings saves made in a forced order, through the real kernel writer', () => {
  it('should keep both saves, each setting as its save left it', async () => {
    // Arrange: the first save (the warden off) has read the file and waits to write.
    const { port, disk } = await world();
    const { gated, reached, release } = parkedFirstWrite(port);
    const first = new ConfigWardenConfigStore(gated);
    const second = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const firstSave = first.write({ ...now, enabled: false }, { enabled: false } as WardenConfigPatch);
    await reached;

    // Act: the second save (a guard threshold) is made while the first waits; then the first goes on.
    await second.write({ ...now, guard: { ...now.guard, threshold: 0.8 } }, {
      guard: { threshold: 0.8 },
    } as WardenConfigPatch);
    release();
    await firstSave;

    // Assert: neither put the other's value back.
    const file = port.file(WARDEN_CONFIG) as WardenFile;
    should(file.enabled).equal(false);
    should(file.guard?.threshold).equal(0.8);
    should(disk()).match(/enabled: false/u);
    should(disk()).match(/threshold: 0\.8/u);
  });

  it('should keep both saves when the order is the other way round', async () => {
    const { port } = await world();
    const { gated, reached, release } = parkedFirstWrite(port);
    const first = new ConfigWardenConfigStore(gated);
    const second = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const firstSave = first.write({ ...now, guard: { ...now.guard, threshold: 0.8 } }, {
      guard: { threshold: 0.8 },
    } as WardenConfigPatch);
    await reached;

    await second.write({ ...now, enabled: false }, { enabled: false } as WardenConfigPatch);
    release();
    await firstSave;

    const file = port.file(WARDEN_CONFIG) as WardenFile;
    should(file.enabled).equal(false);
    should(file.guard?.threshold).equal(0.8);
  });

  it('should answer a first save that names the Jev key with a read-it-again answer when the file moved, writing nothing', async () => {
    // Arrange: the first save (the guard threshold, naming the key) has read the file and waits to write.
    const { port, disk } = await world(true);
    const { gated, reached, release } = parkedFirstWrite(port);
    const first = new ConfigWardenConfigStore(gated);
    const second = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const firstSave = first.write(
      { ...now, guard: { ...now.guard, threshold: 0.8 } },
      {
        guard: { threshold: 0.8 },
      } as WardenConfigPatch,
      { nameJevKey: true },
    );
    await reached;

    // Act: another save of a different guard setting is made meanwhile; then the first write goes on.
    await second.write({ ...now, guard: { ...now.guard, usdPerMillionInputTokens: 3 } }, {
      guard: { usdPerMillionInputTokens: 3 },
    } as WardenConfigPatch);
    release();

    // Assert: the first is answered "read it again" and wrote nothing over the second; saving again works.
    await should(firstSave).be.rejectedWith(WardenConfigMoved);
    should((port.file(WARDEN_CONFIG) as WardenFile).guard?.usdPerMillionInputTokens).equal(3);
    should(disk()).not.match(/JEV_API_KEY/u);
    const again = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    await new ConfigWardenConfigStore(port).write(
      { ...again, guard: { ...again.guard, threshold: 0.8 } },
      {
        guard: { threshold: 0.8 },
      } as WardenConfigPatch,
      { nameJevKey: true },
    );
    const file = port.file(WARDEN_CONFIG) as WardenFile;
    should(file.guard).eql({ threshold: 0.8, usdPerMillionInputTokens: 3 });
    should(disk()).match(/JEV_API_KEY/u);
  });

  it('should keep a first save that names the Jev key held, and a second save of another setting in effect beside it', async () => {
    // Arrange: nobody here may loosen, so the first save (naming the key) waits for the owner.
    const { port, disk } = await world(false);
    const store = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const waiting = await store.write(
      { ...now, guard: { ...now.guard, threshold: 0.8 } },
      {
        guard: { threshold: 0.8 },
      } as WardenConfigPatch,
      { nameJevKey: true },
    );
    should(waiting.length).be.greaterThan(0);
    should(port.fileState(WARDEN_CONFIG).state).equal('held');

    // Act: a second save of another setting, named keys only, beside the waiting one.
    await store.write({ ...now, guard: { ...now.guard, usdPerMillionInputTokens: 3 } }, {
      guard: { usdPerMillionInputTokens: 3 },
    } as WardenConfigPatch);

    // Assert: the second is in effect, the first still waits with its own values.
    should((port.file(WARDEN_CONFIG) as WardenFile).guard?.usdPerMillionInputTokens).equal(3);
    should(port.fileState(WARDEN_CONFIG).state).equal('held');
    should(disk()).match(/JEV_API_KEY/u);
    should(disk()).match(/threshold: 0\.8/u);
  });

  it('should answer a first save that names the Jev key with a read-it-again answer, or keep both saves, when another save lands while its etag is awaited', async () => {
    // Arrange: the first save asks for the file's etag and is held there; the file is read only when that answers.
    const { port } = await world(true);
    const { gated, reached, release } = parkedFirstEtag(port);
    const first = new ConfigWardenConfigStore(gated);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const firstSave = first.write(
      { ...now, guard: { ...now.guard, threshold: 0.8 } },
      { guard: { threshold: 0.8 } } as WardenConfigPatch,
      { nameJevKey: true },
    );
    await reached;

    // Act: another save of the same section lands; then the etag is answered.
    await new ConfigWardenConfigStore(port).write({ ...now, guard: { ...now.guard, usdPerMillionInputTokens: 3 } }, {
      guard: { usdPerMillionInputTokens: 3 },
    } as WardenConfigPatch);
    release();
    const answer = await firstSave.then(
      () => undefined,
      (error: unknown) => error,
    );

    // Assert: either the first was told to read again, or both saves are kept; never the second one undone.
    if (answer !== undefined) should(answer).be.instanceOf(WardenConfigMoved);
    const guard = (port.file(WARDEN_CONFIG) as WardenFile).guard;
    should(guard?.usdPerMillionInputTokens).equal(3);
    if (answer === undefined) should(guard?.threshold).equal(0.8);
  });

  it('should hold a save that loosens, with nothing waiting before, when the caller may not loosen', async () => {
    const { port, disk } = await world(false);
    const store = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    should(port.fileState(WARDEN_CONFIG).state).equal('valid');

    const waiting = await store.write({ ...now, caps: { ...now.caps, jevUsdPerDay: 5 } }, {
      caps: { jevUsdPerDay: 5 },
    } as WardenConfigPatch);

    should(waiting.length).equal(1);
    should((port.file(WARDEN_CONFIG) as WardenFile).caps).equal(undefined);
    should(port.fileState(WARDEN_CONFIG).state).equal('held');
    should(disk()).match(/jevUsdPerDay: 5/u);
  });

  it('should write nothing for a save that names no key when nothing waits, and only name the Jev key when asked', async () => {
    const { port, disk } = await world(true);
    const store = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    const before = disk();

    should(await store.write(now, {} as WardenConfigPatch)).eql([]);
    should(disk()).equal(before);

    should(await store.write(now, {} as WardenConfigPatch, { nameJevKey: true })).eql([]);
    should(store.jevKeyNamed()).equal(true);
  });

  it('should still write a setting the file does not hold yet, without writing the defaults beside it', async () => {
    const { port, disk } = await world();
    const store = new ConfigWardenConfigStore(port);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});

    await store.write({ ...now, caps: { ...now.caps, investigationUsdPerDay: 1 } }, {
      caps: { investigationUsdPerDay: 1 },
    } as WardenConfigPatch);

    const file = port.file(WARDEN_CONFIG) as WardenFile;
    should(file.caps).eql({ investigationUsdPerDay: 1 });
    should(file.enabled).equal(true);
    should(disk()).not.match(/intervalMinutes/u);
  });

  it('should leave the jobs under a move unnamed when the page saves the box beside them, so they are still told of first', async () => {
    // Arrange: the file says nothing of a move; the page shows the defaults, the jobs' box ticked among them.
    const { port, disk } = await world(true);
    const now = effectiveWardenConfig(port.file(WARDEN_CONFIG) ?? {});
    should(now.autoMove.forceStopBackground).equal(true);
    const next = { ...now, autoMove: { ...now.autoMove, waitMinutes: 3 } };

    // Act
    await new ConfigWardenConfigStore(port).write(next, wardenConfigPatchFrom(now, next));

    // Assert
    const file = port.file(WARDEN_CONFIG) as WardenFile;
    should(file.autoMove).eql({ waitMinutes: 3 });
    should(disk()).not.match(/forceStopBackground/u);
    should(stopsJobsInWords(file)).equal(false);
  });
});
