import { describe, expect, test } from 'bun:test';
import { createConfigFiles } from '../../../kernel/host/config/service.ts';
import { createMemoryHostFs } from '../../../kernel/host/state/memory-fs.ts';
import { DEFAULT_GATE_CONFIG, GateConfigFile } from '../../contract/index.ts';
import { GateConfigWriter } from '../../daemon/adapters/config/gate-config-writer.ts';

/**
 * G131 a disk edit of `config/gate.yaml` is always held. Gate's own writer saves one top-level key with
 * `confirmedLoosening`, so it must be made to BOTH versions of the file: the owner's save of one key never confirms an
 * edit a hand (a ferret's shell) left held on the disk.
 */
const HOME = '/home/fy';
const PATH = `${HOME}/config/gate.yaml`;

const OFF = [
  { capability: 'terminal', axis: 'use', on: false },
  { capability: 'terminal', axis: 'configure', on: false },
] as const;

const silent = { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} };
const clock = { nowMs: () => 1_000_000, after: () => () => {}, every: () => () => {} };

async function filesOver(fs: ReturnType<typeof createMemoryHostFs>, def: unknown = GateConfigFile) {
  const files = createConfigFiles({
    home: HOME,
    fs,
    clock,
    log: silent as never,
    binary: 'fy',
    defs: [{ plugin: 'gate', def: def as never }],
    judge: () => false,
    // The daemon's own key stays the same after a restart, so the mark of a waiting change does too.
    etagKey: new Uint8Array(32).fill(7),
  });
  await files.reload();
  return files;
}

async function gateFiles() {
  const fs = createMemoryHostFs();
  const files = await filesOver(fs);
  const writer = new GateConfigWriter(() => files.writer(), { plugin: 'gate', def: GateConfigFile } as never);
  // The owner's first grant save creates the file; nothing is held.
  await writer.writeGrantChanges(
    [{ capability: 'fleet', axis: 'use', on: true }],
    [{ capability: 'fleet', axis: 'use', on: true }],
  );
  const port = files.port('gate');
  const inEffect = () =>
    port.file(GateConfigFile as never) as {
      warden: { remote: boolean };
      grants: { terminal: { use: boolean; configure: boolean } };
    };
  return { fs, files, writer, inEffect };
}

describe('G131 a hand edit of gate.yaml stays held when the owner saves another key', () => {
  test('G131 a hand edit turning on a remote warden is held, and the owner narrowing a grant does not put it into effect', async () => {
    const { fs, files, writer, inEffect } = await gateFiles();
    expect(inEffect().warden.remote).toBe(false);
    // A local process edits the file on disk: a loosening, so the load holds it.
    await fs.writeAtomic(PATH, 'warden:\n  remote: true\n', 0o600);
    await files.reload();
    expect(files.held().map(edit => edit.sentences)).toEqual([['A Warden on another computer may reach this one']]);
    // The owner narrows a grant from the app: Gate's route already decided THIS change may be made.
    await writer.writeGrantChanges(OFF, []);
    expect(inEffect().warden.remote).toBe(false);
    expect(files.held().length).toBe(1);
  });

  test('G131 a hand edit widening a grant is held, and the owner saving the security settings does not put it into effect', async () => {
    const { fs, files, writer, inEffect } = await gateFiles();
    // The owner narrows the terminal grant: in effect, nothing held.
    await writer.writeGrantChanges(OFF, []);
    expect(inEffect().grants.terminal).toEqual({ use: false, configure: false });
    // A local process turns it back on by hand: a widening, so the load holds it.
    await fs.writeAtomic(PATH, 'grants:\n  terminal:\n    use: true\n    configure: true\n', 0o600);
    await files.reload();
    expect(files.held().length).toBe(1);
    await writer.writeSecurityChanges(
      { idleExpiryDays: DEFAULT_GATE_CONFIG.security.idleExpiryDays - 1 },
      [],
      () => true,
    );
    expect(inEffect().grants.terminal).toEqual({ use: false, configure: false });
    expect(files.held().length).toBe(1);
  });
});

describe('a change that waited before an update', () => {
  test('waits on in the new words, is not in effect, and only a yes to that very change puts it there', async () => {
    const fs = createMemoryHostFs();
    // The version before: the same rule with the words it had then.
    const before = await filesOver(fs, {
      ...GateConfigFile,
      loosens: (from: never, to: never) =>
        (GateConfigFile.loosens(from, to) as readonly string[]).map(() => 'grants terminal.use turned on'),
    });
    await fs.writeAtomic(PATH, 'grants:\n  terminal:\n    use: false\n', 0o600);
    await before.reload();
    await fs.writeAtomic(PATH, 'grants:\n  terminal:\n    use: true\n', 0o600);
    await before.reload();
    const [waited] = before.held();
    expect(waited?.sentences).toEqual(['grants terminal.use turned on']);

    const after = await filesOver(fs);
    const inEffect = () =>
      (after.port('gate').file(GateConfigFile as never) as { grants: { terminal: { use: boolean } } }).grants.terminal
        .use;
    expect(after.held().map(edit => [edit.etag, edit.sentences])).toEqual([
      [
        waited?.etag ?? 'none',
        ['Paired devices may open a terminal on this computer, run anything in it, and answer what your ferrets ask'],
      ],
    ]);
    expect(inEffect()).toBe(false);
    // Another save that Gate allowed does not carry it along.
    const writer = new GateConfigWriter(() => after.writer(), { plugin: 'gate', def: GateConfigFile } as never);
    await writer.writeSecurityChanges({ idleExpiryDays: 5 }, [], () => true);
    expect([inEffect(), after.held().length]).toEqual([false, 1]);
    expect(await after.writer().confirm(after.held()[0]?.id ?? '')).toBe(true);
    expect([inEffect(), after.held().length]).toEqual([true, 0]);
  });
});
