/**
 * A permission or security save writes only what changed, one save at a time.
 *
 * The real services (`GrantService`, `SecuritySettingsService`), Gate's own `GateConfigWriter` and the kernel's REAL
 * config service over an in-memory disk; `gate.yaml` is what the person's save lands in.
 */
import { describe, expect, test } from 'bun:test';
import { config, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import {
  type CapabilityGrants,
  type CapabilityPresentation,
  DEFAULT_CAPABILITY_GRANTS,
  DEFAULT_SECURITY_SETTINGS,
  type GrantAuditEntryView,
  GateConfigFile,
  securitySettingsOf,
} from '../../../contract/index.ts';
import { GateConfigWriter, GateSettingMovedMeanwhile } from '../../../daemon/adapters/config/gate-config-writer.ts';
import { policyInEffect } from '../../../daemon/lib/policy/in-effect.ts';
import { GrantError, GrantService } from '../../../daemon/lib/grants/service.ts';
import { DAMAGED_SECURITY_SETTINGS, SecuritySettingsService } from '../../../daemon/lib/security/service.ts';

const HOME = '/home/fy';
const PATH = `${HOME}/config/gate.yaml`;
const NOW = '2026-12-22T12:00:00.000Z';

const owner: CapabilityPresentation = { local: true, adminToken: true, actor: 'admin-cli', stepUp: false };
const phone: CapabilityPresentation = {
  local: false,
  adminToken: false,
  actor: 'device:phone',
  stepUp: true,
  deviceGrants: DEFAULT_CAPABILITY_GRANTS,
};
const atMachine = { hostLocal: true, actor: 'admin-cli', mayStill: () => true };
const remote = (claim = false, mayStill: () => boolean = () => true) => ({
  hostLocal: false,
  actor: 'device:phone',
  claimFreshPasskey: () => claim,
  mayStill,
});

/** A held edit: a hand-written line that loosens, so it waits for the owner. */
const WAITING_WARDEN = 'warden:\n  remote: true\n';

async function machine(text?: string) {
  const fs = state.createMemoryHostFs();
  if (text !== undefined) fs.seed(PATH, text);
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock(NOW),
    log: scopedLog(() => {}, 'test'),
    binary: 'fy',
    defs: [{ plugin: 'gate', def: GateConfigFile }],
  });
  await files.reload();
  const port = files.port('gate');
  const policy = () =>
    policyInEffect({ file: () => port.file(GateConfigFile), fileState: () => port.fileState(GateConfigFile) });
  const writer = new GateConfigWriter(() => files.writer(), { plugin: 'gate', def: GateConfigFile });
  const history: GrantAuditEntryView[] = [];
  const historyPort = {
    record: async (entry: GrantAuditEntryView) => void history.push(entry),
    recent: async () => ({ entries: [], unreadable: 0, truncated: false }),
  };
  let beforeSecurityWrite: (() => Promise<void>) | undefined;
  const security = new SecuritySettingsService({
    document: {
      read: () => {
        const current = policy();
        return current === undefined
          ? { kind: 'damaged' }
          : { kind: 'document', settings: securitySettingsOf(current.security) };
      },
      write: async (changed, widening, mayStill) => {
        await beforeSecurityWrite?.();
        await writer.writeSecurityChanges(changed, widening, mayStill);
      },
    },
    history: historyPort,
    clock: { now: () => NOW },
    widenCommand: 'fy daemon security set',
  });
  const grants = new GrantService({
    document: {
      read: () => policy()?.grants,
      written: () => [],
      write: async (changes, widening) => await writer.writeGrantChanges(changes, widening),
    },
    history: historyPort,
    clock: { now: () => NOW },
    clientName: 'fy',
  });
  return {
    fs,
    files,
    port,
    policy,
    grants,
    security,
    history,
    disk: () => String(fs.snapshot().get(PATH)),
    onSecurityWrite: (hook: () => Promise<void>) => {
      beforeSecurityWrite = hook;
    },
  };
}

const on = (grants: CapabilityGrants | undefined, name: keyof CapabilityGrants, axis: 'use' | 'configure') =>
  grants?.[name][axis];

describe('a permission save writes only the axes that changed', () => {
  test('two saves at once, different capabilities: both hold', async () => {
    const m = await machine();
    await Promise.all([
      m.grants.patch({ terminal: { use: false } }, phone),
      m.grants.patch({ browser: { use: false } }, owner),
    ]);
    expect(on(m.policy()?.grants, 'terminal', 'use')).toBe(false);
    expect(on(m.policy()?.grants, 'browser', 'use')).toBe(false);
    expect(m.history.map(entry => entry.changes)).toEqual([['terminal.use=off'], ['browser.use=off']]);
  });

  test('an axis that was not named, and one named with the value it already has, are not written', async () => {
    const m = await machine('# the owner’s grants\ngrants:\n  terminal:\n    use: true\n');
    await m.grants.patch({ terminal: { use: true, configure: false }, browser: { use: true } }, phone);
    expect(m.disk()).toContain('# the owner’s grants');
    expect(m.disk()).toContain('configure: false');
    expect(m.disk()).not.toContain('browser');
    expect(m.history.map(entry => entry.changes)).toEqual([['terminal.configure=off']]);
  });

  test('a save that changes nothing writes nothing and records nothing', async () => {
    const m = await machine('grants:\n  terminal:\n    use: false\n');
    const before = m.disk();
    await m.grants.patch({ terminal: { use: false } }, owner);
    expect(m.disk()).toBe(before);
    expect(m.history).toEqual([]);
  });

  test('another capability waiting in the file keeps waiting, unchanged, and is not put into effect', async () => {
    const m = await machine('grants:\n  browser:\n    use: false\n');
    m.fs.seed(PATH, 'grants:\n  browser:\n    use: true\n');
    await m.files.reload();
    expect(m.port.fileState(GateConfigFile).state).toBe('held');
    await m.grants.patch({ terminal: { use: false } }, phone);
    expect(on(m.policy()?.grants, 'terminal', 'use')).toBe(false);
    expect(on(m.policy()?.grants, 'browser', 'use')).toBe(false);
    expect(m.port.fileState(GateConfigFile).state).toBe('held');
    expect(m.files.writer().held()).toHaveLength(1);
    expect(m.disk()).toContain('use: true');
  });

  test('a waiting change of the OTHER axis of the same capability keeps waiting too', async () => {
    const m = await machine('grants:\n  terminal:\n    use: false\n    configure: false\n');
    m.fs.seed(PATH, 'grants:\n  terminal:\n    use: true\n    configure: false\n');
    await m.files.reload();
    await m.grants.patch({ terminal: { configure: false } }, owner);
    await m.grants.patch({ browser: { configure: false } }, owner);
    expect(on(m.policy()?.grants, 'terminal', 'use')).toBe(false);
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('one axis of a capability changes, the other axis of it stays as it is in effect', async () => {
    const m = await machine('grants:\n  terminal:\n    use: false\n    configure: true\n');
    await m.grants.patch({ terminal: { configure: false } }, owner);
    expect(m.policy()?.grants.terminal).toEqual({ use: false, configure: false });
    expect(m.disk()).toMatch(/use: false/);
  });

  test('the file without the block, without that capability, or empty: nothing the save does not name turns on', async () => {
    for (const text of [undefined, '', 'warden:\n  remote: false\n', 'grants:\n  browser:\n    use: false\n']) {
      const m = await machine(text);
      const before = m.policy()?.grants as CapabilityGrants;
      await m.grants.patch({ terminal: { configure: false } }, phone);
      const after = m.policy()?.grants as CapabilityGrants;
      expect(after.terminal).toEqual({ use: before.terminal.use, configure: false });
      expect(after.browser).toEqual(before.browser);
    }
  });

  test('a file that does not read is not a base to change: as before, nothing is saved', async () => {
    const m = await machine('grants: [broken\n');
    const before = m.disk();
    await expect(m.grants.patch({ terminal: { use: false } }, phone)).rejects.toBeInstanceOf(GrantError);
    expect(m.disk()).toBe(before);
  });

  test('a remote save that would turn an axis on is refused before anything is written', async () => {
    const m = await machine('grants:\n  terminal:\n    use: false\n');
    const before = m.disk();
    await expect(m.grants.patch({ terminal: { use: true } }, phone)).rejects.toMatchObject({ failure: 'forbidden' });
    expect(m.disk()).toBe(before);
    expect(m.history).toEqual([]);
  });

  test('the machine itself may turn an axis on, as before', async () => {
    const m = await machine('grants:\n  terminal:\n    use: false\n');
    await m.grants.patch({ terminal: { use: true } }, owner);
    expect(on(m.policy()?.grants, 'terminal', 'use')).toBe(true);
    expect(m.files.writer().held()).toHaveLength(0);
  });
});

describe('a save and a confirmation of a waiting edit, one after the other', () => {
  const ticks = async (n: number) => {
    for (let i = 0; i < n; i += 1) await Promise.resolve();
  };

  test('permissions: the confirmed edit and the save both hold, whichever lands first', async () => {
    for (let offset = 0; offset < 40; offset += 1) {
      const m = await machine('grants:\n  fleet:\n    use: true\n');
      m.fs.seed(PATH, `${WAITING_WARDEN}grants:\n  terminal:\n    use: false\n`);
      await m.files.reload();
      const [waiting] = m.files.writer().held();
      expect(waiting).toBeDefined();
      const confirming = m.files.writer().confirm((waiting as { id: string }).id);
      await ticks(offset);
      const saving = m.grants.patch({ browser: { use: false } }, phone);
      await Promise.all([confirming, saving]);
      expect(on(m.policy()?.grants, 'terminal', 'use')).toBe(false);
      expect(on(m.policy()?.grants, 'browser', 'use')).toBe(false);
    }
  });

  test('security: the confirmed edit and a save of another setting both hold', async () => {
    const block = (hours: number) =>
      `security:\n  unlockOnOpen: true\n  unlockValidityHours: ${hours}\n  stepUpOnActions: false\n  stepUpWindowMinutes: ${DEFAULT_SECURITY_SETTINGS.stepUpWindowMinutes}\n  deviceKeyRotationDays: 30\n  idleExpiryDays: 30\n`;
    for (let offset = 0; offset < 40; offset += 1) {
      const m = await machine(block(8));
      m.fs.seed(PATH, `${WAITING_WARDEN}${block(2)}`);
      await m.files.reload();
      const [waiting] = m.files.writer().held();
      const confirming = m.files.writer().confirm((waiting as { id: string }).id);
      await ticks(offset);
      const saving = m.security.patch({ idleExpiryDays: 20 }, remote());
      await Promise.all([confirming, saving]);
      expect(m.policy()?.security.unlockValidityHours).toBe(2);
      expect(m.policy()?.security.idleExpiryDays).toBe(20);
    }
  });
});

describe('a security save writes only the fields that changed', () => {
  test('the file with no security block, and with one: only the change differs, nothing turns on', async () => {
    for (const text of [
      undefined,
      '',
      'warden:\n  remote: false\n',
      '# mine\nsecurity:\n  unlockOnOpen: true\n  unlockValidityHours: 8\n  stepUpOnActions: false\n  stepUpWindowMinutes: 0\n  deviceKeyRotationDays: 30\n  idleExpiryDays: 30\n',
    ]) {
      const m = await machine(text);
      const before = m.policy()?.security;
      await m.security.patch({ unlockValidityHours: 2 }, remote());
      expect(m.policy()?.security).toEqual({ ...before, unlockValidityHours: 2 } as never);
    }
  });

  test('comments in gate.yaml survive a save', async () => {
    const m = await machine('# the owner’s file\ngrants:\n  terminal:\n    use: true # careful\n');
    await m.grants.patch({ browser: { use: false } }, phone);
    expect(m.disk()).toContain('# the owner’s file');
    expect(m.disk()).toContain('use: true # careful');
  });

  test('a save that no longer fits what is in effect is refused, and nothing is touched', async () => {
    const m = await machine();
    // The setting changes before the save is written.
    m.onSecurityWrite(async () => {
      m.onSecurityWrite(async () => {});
      await m.files
        .writer()
        .write(
          { plugin: 'gate', def: GateConfigFile },
          { patch: { security: { ...DEFAULT_SECURITY_SETTINGS, memberUnlockDays: 30, unlockValidityHours: 2 } } },
          { confirmedLoosening: true },
        );
    });
    const failure = await m.security.patch({ unlockValidityHours: 4 }, remote()).catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GateSettingMovedMeanwhile);
    expect((failure as Error).message).toBe(
      'Not saved: this setting changed on the machine meanwhile. Look at it and save again.',
    );
    expect(m.policy()?.security.unlockValidityHours).toBe(2);
    expect(m.files.writer().held()).toHaveLength(0);
    expect(m.history).toEqual([]);
  });

  test('a refusal leaves a waiting edit as it was, byte for byte, and a waiting edit never causes one', async () => {
    const m = await machine('grants:\n  fleet:\n    use: true\n');
    m.fs.seed(PATH, WAITING_WARDEN);
    await m.files.reload();
    const waiting = m.disk();
    // a narrowing save beside a waiting edit is written, never refused because of it
    await m.security.patch({ idleExpiryDays: 20 }, remote());
    expect(m.policy()?.security.idleExpiryDays).toBe(20);
    expect(m.files.writer().held()).toHaveLength(1);
    // the setting changes before the save is written: refused, the file is exactly what it was
    const atRefusal = () => m.disk();
    let seen = '';
    m.onSecurityWrite(async () => {
      m.onSecurityWrite(async () => {});
      await m.files
        .writer()
        .write(
          { plugin: 'gate', def: GateConfigFile },
          { patch: { security: { ...(m.policy()?.security as object), unlockValidityHours: 2 } } },
          { confirmedLoosening: true },
        );
      seen = atRefusal();
    });
    await expect(m.security.patch({ unlockValidityHours: 4 }, remote())).rejects.toBeInstanceOf(
      GateSettingMovedMeanwhile,
    );
    expect(m.disk()).toBe(seen);
    expect(waiting).toContain('remote: true');
  });

  test('one request naming two settings: the yes covers only the setting Gate allowed', async () => {
    const m = await machine(
      `security:\n  unlockOnOpen: true\n  unlockValidityHours: 8\n  stepUpOnActions: false\n  stepUpWindowMinutes: ${DEFAULT_SECURITY_SETTINGS.stepUpWindowMinutes}\n  deviceKeyRotationDays: 30\n  idleExpiryDays: 30\n`,
    );
    // Another setting changes before the save is written.
    m.onSecurityWrite(async () => {
      m.onSecurityWrite(async () => {});
      await m.files
        .writer()
        .write(
          { plugin: 'gate', def: GateConfigFile },
          { patch: { security: { idleExpiryDays: 10 } }, within: ['security'] },
          { confirmedLoosening: true },
        );
    });
    const failure = await m.security
      .patch({ unlockValidityHours: 12, idleExpiryDays: 20 }, remote(true))
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GateSettingMovedMeanwhile);
    expect(m.policy()?.security.idleExpiryDays).toBe(10);
    expect(m.policy()?.security.unlockValidityHours).toBe(DEFAULT_SECURITY_SETTINGS.unlockValidityHours);
  });

  test('a raise whose right is gone when the kernel judges it is refused, nothing is written', async () => {
    const m = await machine();
    let still = true;
    m.onSecurityWrite(async () => {
      still = false;
    });
    const failure = await m.security
      .patch(
        { unlockValidityHours: 12 },
        remote(true, () => still),
      )
      .catch((e: unknown) => e);
    expect(failure).toBeInstanceOf(GateSettingMovedMeanwhile);
    expect(m.policy()?.security.unlockValidityHours).toBe(DEFAULT_SECURITY_SETTINGS.unlockValidityHours);
    expect(m.history).toEqual([]);
  });

  test('the machine itself, and a fresh passkey for the unlock hours, may widen as before', async () => {
    const m = await machine();
    await m.security.patch({ unlockValidityHours: 4 }, atMachine);
    expect(m.policy()?.security.unlockValidityHours).toBe(4);
    await m.security.patch({ unlockValidityHours: 12 }, remote(true));
    expect(m.policy()?.security.unlockValidityHours).toBe(12);
    expect(m.files.writer().held()).toHaveLength(0);
  });
});

describe('a security save when the file in effect and the file waiting do not both hold the block', () => {
  const block = (hours: number) =>
    `security:\n  unlockOnOpen: true\n  unlockValidityHours: ${hours}\n  stepUpOnActions: false\n  stepUpWindowMinutes: ${DEFAULT_SECURITY_SETTINGS.stepUpWindowMinutes}\n  deviceKeyRotationDays: 30\n  idleExpiryDays: 30\n`;
  const NO_BLOCK = 'grants:\n  fleet:\n    use: true\n';

  test('no block in effect, a whole block waiting that lowers the unlock: a waiting edit confirmed during a save keeps its value', async () => {
    const m = await machine(NO_BLOCK);
    m.fs.seed(PATH, `${NO_BLOCK}${WAITING_WARDEN}${block(2)}`);
    await m.files.reload();
    const [waiting] = m.files.writer().held();
    let confirming: Promise<boolean> | undefined;
    m.onSecurityWrite(async () => {
      confirming = m.files.writer().confirm((waiting as { id: string }).id);
    });
    await m.security.patch({ idleExpiryDays: 60 }, atMachine);
    await confirming;
    expect(m.policy()?.security.unlockValidityHours).toBe(2);
    expect(m.policy()?.security.idleExpiryDays).toBe(60);
  });

  test('no block in effect, a whole block waiting: a narrowing save leaves the waiting block and the waiting edit as they were', async () => {
    const m = await machine(NO_BLOCK);
    m.fs.seed(PATH, `${NO_BLOCK}${WAITING_WARDEN}${block(2)}`);
    await m.files.reload();
    await m.security.patch({ idleExpiryDays: 20 }, remote());
    expect(m.policy()?.security.idleExpiryDays).toBe(20);
    expect(m.files.writer().held()).toHaveLength(1);
    expect(m.disk()).toContain('unlockValidityHours: 2');
    expect(m.disk()).toContain('remote: true');
  });

  test('a block in effect, what waits has no block (deleted: it reads as the product value, wider): a narrowing save still goes through', async () => {
    const m = await machine(block(2));
    m.fs.seed(PATH, NO_BLOCK);
    await m.files.reload();
    expect(m.files.writer().held()).toHaveLength(1);
    await m.security.patch({ idleExpiryDays: 20 }, remote());
    expect(m.policy()?.security.idleExpiryDays).toBe(20);
    expect(m.policy()?.security.unlockValidityHours).toBe(2);
    expect(m.files.writer().held()).toHaveLength(1);
  });
});

describe('a security block in gate.yaml: a field left out reads as the product value, damage stays damage', () => {
  const block = (lines: Record<string, string | number | boolean>) =>
    `security:\n${Object.entries(lines)
      .map(([key, value]) => `  ${key}: ${String(value)}\n`)
      .join('')}`;
  const FULL = {
    unlockOnOpen: true,
    unlockValidityHours: 2,
    stepUpOnActions: false,
    stepUpWindowMinutes: 1,
    deviceKeyRotationDays: 30,
    idleExpiryDays: 30,
  };

  /** The same disk, started again (the daemon was off while the file was edited). */
  async function restarted(m: Awaited<ReturnType<typeof machine>>, text: string) {
    m.fs.seed(PATH, text);
    const files = config.createConfigFiles({
      home: HOME,
      fs: m.fs,
      clock: fixedClock(NOW),
      log: scopedLog(() => {}, 'test'),
      binary: 'fy',
      defs: [{ plugin: 'gate', def: GateConfigFile }],
    });
    await files.reload();
    const port = files.port('gate');
    return {
      files,
      port,
      policy: () =>
        policyInEffect({ file: () => port.file(GateConfigFile), fileState: () => port.fileState(GateConfigFile) }),
    };
  }

  test.each([
    ['a misspelled field', `security:\n  unlockValidty: 8\n`],
    ['a wrong type', block({ unlockOnOpen: '"yes"' })],
    ['a number out of bounds', block({ unlockValidityHours: 1000 })],
    ['a number below its bounds', block({ idleExpiryDays: 0 })],
    ['a null block', 'security: null\n'],
    ['a list', 'security:\n  - 1\n'],
  ])('%s: refused, the last good version stays in effect', async (_kind, text) => {
    const m = await machine(block(FULL));
    m.fs.seed(PATH, text);
    await m.files.reload();
    expect(m.port.fileState(GateConfigFile).state).toBe('invalid');
    expect(m.policy()?.security.unlockValidityHours).toBe(2);
  });

  test.each([
    ['a misspelled field', `security:\n  unlockValidty: 8\n`],
    ['a wrong type', block({ unlockOnOpen: '"yes"' })],
    ['a number out of bounds', block({ unlockValidityHours: 1000 })],
    ['a null block', 'security: null\n'],
    ['a list', 'security:\n  - 1\n'],
  ])(
    '%s with no last good version: undetermined, and the settings are the strict damaged ones',
    async (_kind, text) => {
      const m = await machine(text);
      expect(m.policy()).toBeUndefined();
      expect(m.security.view({ hostLocal: true, actor: 'x', mayStill: () => true }).source).toBe('damaged');
      expect(m.security.current().unlockValidityHours).toBe(DAMAGED_SECURITY_SETTINGS.unlockValidityHours);
      expect(m.security.current().unlockOnOpen).toBe(true);
    },
  );

  test('a line deleted that made something stricter is held, on a running daemon, naming the field', async () => {
    const m = await machine(block(FULL));
    m.fs.seed(
      PATH,
      block({ ...FULL, unlockValidityHours: undefined as never }).replace('  unlockValidityHours: undefined\n', ''),
    );
    await m.files.reload();
    expect(m.policy()?.security.unlockValidityHours).toBe(2);
    const [held] = m.files.writer().held();
    expect(held?.sentences.join(' ')).toContain('An unlock with a passkey lasts longer: ');
  });

  test('and when it was deleted while the daemon was off; and the whole block deleted', async () => {
    for (const text of [
      block({ ...FULL }).replace('  unlockValidityHours: 2\n', ''),
      'grants:\n  fleet:\n    use: true\n',
    ]) {
      const m = await machine(block(FULL));
      const again = await restarted(m, text);
      expect(again.policy()?.security.unlockValidityHours).toBe(2);
      expect(
        again.files
          .writer()
          .held()
          .map(edit => edit.sentences.join(' '))
          .join(' '),
      ).toContain('An unlock with a passkey lasts longer: ');
    }
  });

  test('a half block that is stricter than the default takes effect at once; one whose silence is wider is held', async () => {
    const m = await machine(block({ ...FULL, unlockValidityHours: 4 }));
    m.fs.seed(PATH, block({ unlockValidityHours: 2 }));
    await m.files.reload();
    expect(m.policy()?.security).toMatchObject({ unlockValidityHours: 2, idleExpiryDays: 30, unlockOnOpen: true });
    expect(m.files.writer().held()).toHaveLength(0);
    const wider = await machine(block(FULL));
    wider.fs.seed(PATH, block({ idleExpiryDays: 10 }));
    await wider.files.reload();
    expect(wider.policy()?.security.unlockValidityHours).toBe(2);
    const [held] = wider.files.writer().held();
    expect(held?.sentences.join(' ')).toContain('An unlock with a passkey lasts longer: ');
  });

  test('a security save that does not name the member unlock leaves it alone, in the file and in what waits', async () => {
    const m = await machine(`${block(FULL)}  memberUnlockDays: 20\n`);
    m.fs.seed(PATH, `${block(FULL)}  memberUnlockDays: 25\n`);
    await m.files.reload();
    await m.security.patch({ idleExpiryDays: 20 }, remote());
    expect(m.policy()?.security.memberUnlockDays).toBe(20);
    expect(m.policy()?.security.idleExpiryDays).toBe(20);
    expect(m.disk()).toContain('memberUnlockDays: 25');
    expect(m.files.writer().held()).toHaveLength(1);
  });

  test('a half block in the file, and the file without a block: a save changes only what it names', async () => {
    for (const text of [block({ unlockValidityHours: 2 }), 'grants:\n  fleet:\n    use: true\n', '']) {
      const m = await machine(text);
      const before = m.policy()?.security;
      await m.security.patch({ idleExpiryDays: 20 }, remote());
      expect(m.policy()?.security).toEqual({ ...before, idleExpiryDays: 20 } as never);
    }
  });
});
