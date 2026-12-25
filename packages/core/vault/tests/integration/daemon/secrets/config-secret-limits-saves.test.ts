/**
 * A secret's limits save sends only the key the person named (hosts, or programs), through the kernel's real config
 * writer over an in-memory disk. The order of two saves is FORCED by a gate on the write of the first one (no clock, no
 * many tries); the plain case needs no timing at all: a host change that waits for the owner is still waiting, unchanged,
 * after the programs are saved.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { ConfigPort, Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { limitsFileName, VaultLimitsFile } from '../../../../contract/index.ts';
import { ConfigSecretLimits } from '../../../../daemon/adapters/secrets/config-secret-limits.ts';

const HOME = '/home/fy';
const KEY = 'GROQ_API_KEY';
const PATH = `${HOME}/config/vault-limits/${limitsFileName(KEY)}.yaml`;
const IN_EFFECT = 'hosts: [a.example, b.example]\nprograms: [curl, wget]\n';

const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

/** `judge`: whether Gate lets a widening into effect at once (the owner at the machine) or holds it (a plain phone). */
async function world(judge: boolean) {
  const fs = state.createMemoryHostFs();
  fs.seed(PATH, IN_EFFECT);
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-22T09:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'vault', def: VaultLimitsFile }],
    judge: () => judge,
  });
  await files.reload();
  // A file seen for the first time waits for the owner: confirm it, so what follows starts from a settled file.
  for (const edit of files.held()) should(await files.confirm(edit.id)).equal(true);
  const port = files.port('vault');
  should(port.fileState(VaultLimitsFile, limitsFileName(KEY)).state).equal('valid');
  return { fs, files, port, disk: () => String(fs.snapshot().get(PATH)) };
}

const inEffect = (port: ConfigPort) => port.collection(VaultLimitsFile).get(limitsFileName(KEY));

/** `port`, except that the first write made through it waits until `release()`; `reached` settles once it waits. */
function parkedFirstWrite(port: ConfigPort) {
  const gate = Promise.withResolvers<undefined>();
  const reached = Promise.withResolvers<undefined>();
  let parked = false;
  const gated = {
    ...port,
    writeAsOwner: async (...args: Parameters<ConfigPort['writeAsOwner']>) => {
      if (!parked) {
        parked = true;
        reached.resolve(undefined);
        await gate.promise;
      }
      return await port.writeAsOwner(...args);
    },
  } as ConfigPort;
  return { gated, reached: reached.promise, release: () => gate.resolve(undefined) };
}

describe('a limits save sends only the key that changed, through the real kernel writer', () => {
  it('should keep a host change that waits for the owner, unchanged, when the programs are saved', async () => {
    // Arrange: a hand edit adds a host (a widening): it waits, the tighter version stays in effect.
    const { fs, files, port } = await world(false);
    fs.seed(PATH, 'hosts: [a.example, b.example, c.example]\nprograms: [curl, wget]\n');
    await files.reload();
    should(port.fileState(VaultLimitsFile, limitsFileName(KEY)).state).equal('held');
    const limits = new ConfigSecretLimits(port);

    // Act: the programs are narrowed (applies at once).
    const saved = await limits.set(KEY, { programs: ['curl'] });

    // Assert: the programs are in effect, the hosts still wait with their own list, and confirming puts them in.
    should(saved.kind).equal('set');
    should(inEffect(port)).eql({ hosts: ['a.example', 'b.example'], programs: ['curl'] });
    should(port.fileState(VaultLimitsFile, limitsFileName(KEY)).state).equal('held');
    for (const edit of files.held()) should(await files.confirm(edit.id)).equal(true);
    should(inEffect(port)).eql({ hosts: ['a.example', 'b.example', 'c.example'], programs: ['curl'] });
  });

  it('should keep both lists as saved when hosts, then programs, are saved in a forced order', async () => {
    // Arrange: the first save (the hosts narrowed) has read the file and waits to write.
    const { port } = await world(true);
    const { gated, reached, release } = parkedFirstWrite(port);
    const firstSave = new ConfigSecretLimits(gated).set(KEY, { hosts: ['a.example'] });
    await reached;

    // Act: the programs are narrowed meanwhile; then the first write goes on.
    await new ConfigSecretLimits(port).set(KEY, { programs: ['curl'] });
    release();
    await firstSave;

    // Assert: each list is as its save left it.
    should(inEffect(port)).eql({ hosts: ['a.example'], programs: ['curl'] });
  });

  it('should keep both lists as saved when programs, then hosts, are saved in a forced order', async () => {
    const { port } = await world(true);
    const { gated, reached, release } = parkedFirstWrite(port);
    const firstSave = new ConfigSecretLimits(gated).set(KEY, { programs: ['curl'] });
    await reached;

    await new ConfigSecretLimits(port).set(KEY, { hosts: ['a.example'] });
    release();
    await firstSave;

    should(inEffect(port)).eql({ hosts: ['a.example'], programs: ['curl'] });
  });

  it('should keep both lists when the first two saves of a secret (hosts, programs) are made in a forced order', async () => {
    // Arrange: no file yet; the first save (hosts) has seen that and waits to write.
    const fs = state.createMemoryHostFs();
    const files = config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-22T09:00:00.000Z'),
      log: quiet,
      binary: 'fy',
      defs: [{ plugin: 'vault', def: VaultLimitsFile }],
      judge: () => true,
    });
    await files.reload();
    const port = files.port('vault');
    const { gated, reached, release } = parkedFirstWrite(port);
    const firstSave = new ConfigSecretLimits(gated).set(KEY, { hosts: ['a.example'] });
    await reached;

    // Act: the programs are saved meanwhile (the file is made); then the first write goes on.
    await new ConfigSecretLimits(port).set(KEY, { programs: ['curl'] });
    release();
    await firstSave;

    // Assert: both lists are as their saves left them.
    should(inEffect(port)).eql({ hosts: ['a.example'], programs: ['curl'] });
  });

  it('should still write both lists of a file that does not exist yet, and a list that is cleared', async () => {
    const fs = state.createMemoryHostFs();
    const files = config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-22T09:00:00.000Z'),
      log: quiet,
      binary: 'fy',
      defs: [{ plugin: 'vault', def: VaultLimitsFile }],
      judge: () => true,
    });
    await files.reload();
    const port = files.port('vault');
    const limits = new ConfigSecretLimits(port);

    await limits.set(KEY, { hosts: ['a.example'] });
    should(inEffect(port)).eql({ hosts: ['a.example'], programs: [] });
    await limits.set(KEY, { programs: ['curl'] });
    await limits.set(KEY, { hosts: [] });

    should(inEffect(port)).eql({ hosts: [], programs: ['curl'] });
  });
});
