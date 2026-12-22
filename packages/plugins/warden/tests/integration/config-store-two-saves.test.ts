/**
 * Two settings saves in flight at once, through the kernel's real config writer: a save sends only the keys that
 * changed, so neither puts back what the other just saved. The order is FORCED by a gate on the write of the first one
 * (no clock, no many tries): the first save has read the file and waits, the second save is made, then the first goes on.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { ConfigPort, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { effectiveWardenConfig, WARDEN_CONFIG, type WardenFile } from '../../contract/index.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/config-store.ts';
import type { WardenConfigPatch } from '../../daemon/lib/index.ts';

const HOME = '/home/fy';
const SEED = '# the owner’s settings\nenabled: true\nguard:\n  threshold: 0.7\n';

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

async function world() {
  const fs = state.createMemoryHostFs();
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-22T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'warden', def: WARDEN_CONFIG }],
    judge: () => false,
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
    writeAsOwner: async (...args: Parameters<ConfigPort['writeAsOwner']>) => (
      await park(), await port.writeAsOwner(...args)
    ),
  } as ConfigPort;
  return { gated, reached: reached.promise, release: () => gate.resolve(undefined) };
}

describe('two settings saves in flight at once, through the real kernel writer', () => {
  it('should keep both saves: a setting turned off is not turned on again by a save of another setting', async () => {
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
});
