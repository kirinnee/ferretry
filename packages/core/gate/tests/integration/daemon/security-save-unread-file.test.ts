/**
 * A security save at the machine when gate.yaml has not been read: nothing is written and nothing comes into effect.
 *
 * Gate's REAL build over the kernel's REAL config service and an in-memory disk, through the real route.
 */
import { describe, expect, test } from 'bun:test';
import { config, scopedLog, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { GateConfigFile } from '../../../contract/index.ts';
import { GrantAuditFile } from '../../../manifest.ts';
import { ADMIN, local } from '../../unit/daemon/support.ts';
import { bodyOf, boot, dispatch, GATE_YAML, HOME, seeded } from '../../support/build-world.ts';

const BROKEN_KEY =
  'grants:\n  terminal:\n    use: false\n    configure: false\n  browsr:\n    use: false\nsecurity:\n  unlockValidityHours: 1\n';
const NO_YAML = 'grants: [broken\n';
/** Written by hand, stricter, and still waiting for its first yes: a remote warden is a loosening, so the file is held. */
const WAITING_FIRST_YES = 'warden:\n  remote: true\ngrants:\n  terminal:\n    use: false\n    configure: false\n';

describe('a security save at the machine when gate.yaml has not been read', () => {
  test.each([
    ['a misspelled key', BROKEN_KEY],
    ['no YAML', NO_YAML],
    ['a hand-written file that waits for its first yes', WAITING_FIRST_YES],
  ])('%s: answered 503, the file untouched, nothing in effect, no history line', async (_name, text) => {
    const fs = state.createMemoryHostFs();
    fs.seed(GATE_YAML, text);
    const files = config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-22T12:00:00Z'),
      log: scopedLog(() => {}, 'test'),
      binary: 'fy',
      defs: [{ plugin: 'gate', def: GateConfigFile }],
    });
    await files.reload();
    const built = boot({ secrets: seeded, realFiles: files });
    await built.settle();
    for (const run of built.jobs.values()) await run().catch(() => undefined);
    expect(built.half.provides.gate.policy()).toBeUndefined();

    const response = await dispatch(built, 'PATCH /v1/security', {
      bearer: ADMIN,
      arrival: local(true),
      body: { idleExpiryDays: 20 },
    });

    expect(response.status).toBe(503);
    expect(bodyOf(response).code).toBe('config_not_saved');
    expect(String(fs.snapshot().get(GATE_YAML))).toBe(text);
    expect(built.half.provides.gate.policy()).toBeUndefined();
    expect(built.folder.raw(GrantAuditFile)).toBeUndefined();
  });

  test.each([
    ['a misspelled key', BROKEN_KEY],
    ['no YAML', NO_YAML],
    ['a hand-written file that waits for its first yes', WAITING_FIRST_YES],
  ])('a permission save asks the same of %s', async (_name, text) => {
    const fs = state.createMemoryHostFs();
    fs.seed(GATE_YAML, text);
    const files = config.createConfigFiles({
      home: HOME,
      fs,
      clock: fixedClock('2026-12-22T12:00:00Z'),
      log: scopedLog(() => {}, 'test'),
      binary: 'fy',
      defs: [{ plugin: 'gate', def: GateConfigFile }],
    });
    await files.reload();
    const built = boot({ secrets: seeded, realFiles: files });
    await built.settle();
    for (const run of built.jobs.values()) await run().catch(() => undefined);

    const response = await dispatch(built, 'PATCH /v1/grants', {
      bearer: ADMIN,
      arrival: local(true),
      body: { browser: { use: false } },
    });

    expect(response.status).toBe(503);
    expect(String(fs.snapshot().get(GATE_YAML))).toBe(text);
    expect(built.half.provides.gate.policy()).toBeUndefined();
    expect(built.folder.raw(GrantAuditFile)).toBeUndefined();
  });
});
