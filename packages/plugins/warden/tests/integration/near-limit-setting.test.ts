/**
 * `autoMove.nearLimitPercent` over the kernel's REAL config reader and writer (an in-memory home): the default on an empty home, 100 (off) kept as
 * written, a number outside 50 to 100 refused with the last good one still in effect, a LOWER number held for the owner and a higher one in effect
 * at once. Made-up numbers only.
 */
import { describe, it } from 'bun:test';
import should from 'should';
import type { Log } from '@ferretry/kernel/contract';
import { config, state } from '@ferretry/kernel/host';
import { fixedClock } from '@ferretry/kernel/testing';
import { effectiveWardenConfig, WARDEN_CONFIG, type WardenFile } from '../../contract/index.ts';
import { ConfigWardenConfigStore } from '../../daemon/adapters/config-store.ts';
import type { WardenConfigPatch } from '../../daemon/lib/index.ts';

const HOME = '/home/fy';
const PATH = `${HOME}/config/warden.yaml`;
const quiet: Log = {
  debug: () => undefined,
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
  child: () => quiet,
} as unknown as Log;

/** A home with the given `warden.yaml` on disk (none: an empty home); the judge never lets a plugin's own loosening into effect. */
async function home(text?: string) {
  const fs = state.createMemoryHostFs();
  if (text !== undefined) fs.seed(PATH, text);
  const files = config.createConfigFiles({
    home: HOME,
    fs,
    clock: fixedClock('2026-12-24T22:00:00.000Z'),
    log: quiet,
    binary: 'fy',
    defs: [{ plugin: 'warden', def: WARDEN_CONFIG }],
    judge: () => false,
  });
  await files.reload();
  const port = files.port('warden');
  const near = () => effectiveWardenConfig((port.file(WARDEN_CONFIG) ?? {}) as WardenFile).autoMove.nearLimitPercent;
  return { files, port, near, disk: () => String(fs.snapshot().get(PATH)) };
}

describe('autoMove.nearLimitPercent through the real config files', () => {
  it('should be 95 on an empty home, with no file written for it', async () => {
    const { near, disk } = await home();

    should(near()).equal(95);
    should(disk()).equal('undefined');
  });

  it('should keep 100 (off) as written, and say nothing about it', async () => {
    const { near, files, port } = await home('autoMove:\n  nearLimitPercent: 100\n');

    should(near()).equal(100);
    should(files.status().issues).eql([]);
    should(port.fileState(WARDEN_CONFIG).state).not.equal('held');
  });

  it('should refuse 40 with a sentence, and keep the last good file in effect', async () => {
    const { near, files, disk } = await home('autoMove:\n  nearLimitPercent: 40\n');

    // A file that does not read is never in effect: the defaults stand, the owner is told which file and why.
    should(near()).equal(95);
    const issue = files.status().issues.find(each => each.path === 'warden.yaml');
    should(issue?.severity).equal('error');
    should(issue?.message ?? '').match(/nearLimitPercent|50|too small/u);
    should(disk()).match(/nearLimitPercent: 40/u);
  });

  it('should refuse a later edit to 40 and keep the 99 that was in effect', async () => {
    const { near, port, disk } = await home('autoMove:\n  nearLimitPercent: 99\n');
    should(near()).equal(99);

    // The file is edited by hand to something the schema refuses: last good stays in effect.
    const result = await port.write(WARDEN_CONFIG, undefined, 'autoMove:\n  nearLimitPercent: 40\n');

    should(result.kind).not.equal('written');
    should(near()).equal(99);
    should(disk()).match(/nearLimitPercent: 99/u);
  });

  it('should hold a LOWER number for the owner: not in effect, the file keeping both, the sentence naming both numbers', async () => {
    const { near, port, disk } = await home('autoMove:\n  nearLimitPercent: 95\n');
    const store = new ConfigWardenConfigStore(port);
    const inEffect = effectiveWardenConfig((port.file(WARDEN_CONFIG) ?? {}) as WardenFile);

    const waiting = await store.write({ ...inEffect, autoMove: { ...inEffect.autoMove, nearLimitPercent: 80 } }, {
      autoMove: { nearLimitPercent: 80 },
    } as WardenConfigPatch);

    should(waiting).eql(['A ferret is moved off a login once it is 80% used (was 95%)']);
    should(near()).equal(95);
    should(disk()).match(/nearLimitPercent: 80/u);
    should(port.fileState(WARDEN_CONFIG).state).equal('held');
  });

  it('should put a HIGHER number, and 100, into effect at once', async () => {
    const { near, port } = await home('autoMove:\n  nearLimitPercent: 90\n');
    const store = new ConfigWardenConfigStore(port);

    for (const next of [97, 100]) {
      const inEffect = effectiveWardenConfig((port.file(WARDEN_CONFIG) ?? {}) as WardenFile);
      const waiting = await store.write({ ...inEffect, autoMove: { ...inEffect.autoMove, nearLimitPercent: next } }, {
        autoMove: { nearLimitPercent: next },
      } as WardenConfigPatch);
      should(waiting).eql([]);
      should(near()).equal(next);
    }
  });
});
